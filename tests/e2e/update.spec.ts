// E-UPD: the update alert against a local release server (DUCKVERT_TEST_UPDATE_URL works in
// unpackaged builds only). A development build cannot replace itself, so it offers the page.
import { expect, test } from '@playwright/test';
import { httpFixtureServer } from '../helpers/http-server.ts';
import { launch } from './app.ts';

test('E-UPD-01 a newer release shows the update banner; Later hides it; Settings shows the state', async () => {
  const server = await httpFixtureServer();
  server.file(
    '/latest',
    Buffer.from(
      JSON.stringify({
        tag_name: 'v9.9.9',
        html_url: server.url('/page'),
        assets: [],
      }),
    ),
  );
  const run = await launch({ env: { DUCKVERT_TEST_UPDATE_URL: server.url('/latest') } });
  try {
    await run.page.getByRole('button', { name: 'Settings' }).click();
    await run.page.getByRole('button', { name: 'Check now' }).click();
    const banner = run.page.getByRole('status', { name: 'Updates' });
    await expect(banner).toContainText('Duckvert 9.9.9 is available.');
    await expect(banner.getByRole('button', { name: 'Open the download page' })).toBeVisible();
    await expect(banner).toContainText('development build');
    await expect(run.page.getByRole('checkbox', { name: /Check for new versions/ })).toBeChecked();
    await banner.getByRole('button', { name: 'Later' }).click();
    await expect(banner).toHaveCount(0);
    expect(server.requests.some((r) => r.url === '/latest')).toBe(true);
    expect(run.consoleErrors).toEqual([]);
  } finally {
    await run.close();
    await server.close();
  }
});

test('E-UPD-02 with automatic checks off and no click, the app makes no update request', async () => {
  const server = await httpFixtureServer();
  server.file('/latest', Buffer.from('{}'));
  const run = await launch({ env: { DUCKVERT_TEST_UPDATE_URL: server.url('/latest') } });
  try {
    await run.page.getByRole('button', { name: 'Settings' }).click();
    const box = run.page.getByRole('checkbox', { name: /Check for new versions/ });
    await box.uncheck();
    await expect(box).not.toBeChecked();
    // Past the first automatic check (10 s after start-up).
    await run.page.waitForTimeout(11_000);
    expect(server.requests.filter((r) => r.url === '/latest')).toEqual([]);
  } finally {
    await run.close();
    await server.close();
  }
});
