import { expect, test } from '@playwright/test';
import { apiFunctionNames } from '../../src/shared/ipc.ts';
import { type Launched, launch } from './app.ts';

let run: Launched;

test.beforeEach(async () => {
  run = await launch();
});

test.afterEach(async () => {
  await run.close();
});

test('E-APP-01 starts on the Convert screen without console errors or failed loads', async () => {
  await expect(run.page.getByRole('heading', { name: 'Convert', level: 1 })).toBeVisible();
  await expect(run.page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await run.page.waitForTimeout(300);
  expect(run.consoleErrors).toEqual([]);
  expect(run.failedRequests).toEqual([]);
});

test('E-APP-02 window exposes api and no require, process or ipcRenderer', async () => {
  const globals = await run.page.evaluate(() => ({
    api: typeof (window as unknown as { api: unknown }).api,
    require: typeof (window as unknown as { require: unknown }).require,
    process: typeof (window as unknown as { process: unknown }).process,
    ipcRenderer: typeof (window as unknown as { ipcRenderer: unknown }).ipcRenderer,
    electron: typeof (window as unknown as { electron: unknown }).electron,
  }));
  expect(globals).toEqual({
    api: 'object',
    require: 'undefined',
    process: 'undefined',
    ipcRenderer: 'undefined',
    electron: 'undefined',
  });
});

test('U-IPC-08 the preload exposes exactly the channel functions plus getPathForFile', async () => {
  const names = await run.page.evaluate(() =>
    Object.keys((window as unknown as { api: object }).api).sort(),
  );
  expect(names).toEqual(apiFunctionNames());
  const jobs = await run.page.evaluate(() =>
    (window as unknown as { api: { jobsList(): Promise<unknown[]> } }).api.jobsList(),
  );
  expect(jobs).toEqual([]);
});
