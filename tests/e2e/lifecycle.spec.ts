import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { processAlive } from '../helpers/process.ts';
import { addFiles, launch } from './app.ts';

function bigFiles(dir: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    const p = join(dir, `big${i}.png`);
    copyFileSync(join(GENERATED_FIXTURES_DIR, 'huge-8000.png'), p);
    return p;
  });
}

/**
 * Windows: stop processes whose command line names the folder at `path`. A killed Electron leaves
 * its crash handler running on purpose (it outlives a crash to report it), holding the user-data
 * folder. Matched on the folder's unique name: tmpdir() gives the short 8.3 form
 * (C:\Users\RUNNER~1\…) while the process may have the long one. The name reaches PowerShell
 * through the environment, never inside the command text.
 */
function stopProcessesMentioning(path: string): void {
  if (process.platform !== 'win32') return;
  spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:DUCKVERT_KILL_PATH) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
    ],
    {
      env: { ...process.env, DUCKVERT_KILL_PATH: basename(path) },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
}

/**
 * Kills the app as a crash would. POSIX: only the main process, so the test also sees that the
 * workers' engines die with it. Windows: ChildProcess.kill('SIGKILL') left Playwright's Electron
 * running, and after killing only the main process its GPU and network processes lived on and a
 * new start handed over to them (seen on windows-latest); the whole tree is killed instead, which
 * still leaves the half-written staging folders the next start must clean up.
 */
async function killMainOnly(pid: number | undefined): Promise<void> {
  if (!pid) throw new Error('the app has no process id');
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    process.kill(pid, 'SIGKILL');
  }
  const deadline = Date.now() + 10_000;
  while (processAlive(pid)) {
    if (Date.now() > deadline) throw new Error(`the app (pid ${pid}) did not die`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Windows: how many processes have the folder at `path` on their command line. */
function countProcessesMentioning(path: string): number {
  if (process.platform !== 'win32') return 0;
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:DUCKVERT_KILL_PATH) }).Count',
    ],
    {
      env: { ...process.env, DUCKVERT_KILL_PATH: basename(path) },
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  return Number.parseInt(r.stdout.trim(), 10) || 0;
}

function engineProcessesFor(dir: string): string[] {
  if (process.platform !== 'linux') return [];
  const out: string[] = [];
  for (const p of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      const cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8');
      if (cmd.includes(dir) && !cmd.includes('playwright'))
        out.push(`${p} ${cmd.replaceAll('\0', ' ').slice(0, 120)}`);
    } catch {
      // Gone.
    }
  }
  return out;
}

const partials = (dir: string) =>
  readdirSync(dir).filter((n) => n.startsWith('.duckvert-partial-'));

test('I-PIP-04 killing the app mid-batch leaves no staging folders after the next start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-kill-'));
  const userData = mkdtempSync(join(tmpdir(), 'duckvert-e2e-ud-'));
  try {
    const run = await launch({ userData });
    await addFiles(run, bigFiles(dir, 8));
    await run.page.getByLabel('Convert all to').selectOption('bmp');
    await run.page.getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => partials(dir).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await killMainOnly(run.app.process().pid);
    await new Promise((r) => setTimeout(r, 500));
    // Engines started by the dead app's workers must not keep running.
    await expect.poll(() => engineProcessesFor(dir), { timeout: 5_000 }).toEqual([]);
    if (process.platform === 'win32') {
      // On Windows the dead app's child processes (workers finishing a large image, the crash
      // handler) can hold its single-instance lock for a while, and a new start would hand over
      // to them and exit (unfinished.md). "The next start" here is one after they are gone.
      const deadline = Date.now() + 15_000;
      while (countProcessesMentioning(userData) > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
      }
      if (countProcessesMentioning(userData) > 0) {
        test.info().annotations.push({
          type: 'warning',
          description: 'processes of the killed app were still running after 15 s; stopped them',
        });
        stopProcessesMentioning(userData);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const second = await launch({ userData });
    await expect(second.page.getByRole('heading', { name: 'Convert' })).toBeVisible();
    await expect.poll(() => partials(dir), { timeout: 10_000 }).toEqual([]);
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.bmp'))) {
      expect(f).toMatch(/^big\d+\.bmp$/);
    }
    await second.close();
  } finally {
    // On Windows the killed app's child processes let go of their files a moment after it dies.
    const gone = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
    stopProcessesMentioning(userData);
    rmSync(dir, gone);
    if (process.platform === 'win32') {
      // The test's own scratch folder, not what it checks (the staging folders, above); a
      // crash handler of the killed app that still holds it on Windows must not fail the run.
      try {
        rmSync(userData, gone);
      } catch (err) {
        test.info().annotations.push({ type: 'warning', description: `left ${userData}: ${err}` });
      }
    } else {
      rmSync(userData, gone);
    }
  }
});

test('E-APP-05 closing the window during a batch asks first; confirming cancels and cleans up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-close-'));
  try {
    const run = await launch();
    await addFiles(run, bigFiles(dir, 6));
    await run.page.getByLabel('Convert all to').selectOption('bmp');
    await run.page.getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => partials(dir).length, { timeout: 20_000 }).toBeGreaterThan(0);
    // First answer "Keep converting", then "Stop and quit".
    await run.app.evaluate(({ dialog }) => {
      const answers = [1, 0];
      const g = globalThis as unknown as { __asked: number };
      g.__asked = 0;
      dialog.showMessageBoxSync = (() => {
        g.__asked++;
        return answers.shift() ?? 0;
      }) as typeof dialog.showMessageBoxSync;
    });
    await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await run.page.waitForTimeout(300);
    expect(
      await run.app.evaluate(() => (globalThis as unknown as { __asked: number }).__asked),
    ).toBe(1);
    expect(run.app.windows()).toHaveLength(1);
    const closed = run.app.waitForEvent('close');
    await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await closed;
    expect(partials(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
