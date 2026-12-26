// K-13: a released copy updates itself from GitHub, as a user's copy does. It downloads two
// installers, so it runs only when DUCKVERT_TEST_UPDATE_FROM names the copy to start from: a
// released version, or the path of an installer (to try a build that is not released yet).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { UPDATE_API_URL } from '../../src/main/update/release.ts';
import { UI } from '../../src/renderer/src/lib/messages.ts';
import { waitFor } from '../helpers/process.ts';
import { tempDir } from '../helpers/temp.ts';

const FROM = process.env.DUCKVERT_TEST_UPDATE_FROM ?? '';
const PORT = 9333;
const RELEASES = 'https://github.com/moeMohammad/duckvert/releases/download';
const FILE = (v: string) =>
  ({
    win32: `Duckvert-${v}-x64.exe`,
    linux: `Duckvert-${v}-x86_64.AppImage`,
    darwin: `Duckvert-${v}-arm64.dmg`,
  })[process.platform as 'win32'];

async function get(url: string): Promise<Buffer> {
  const res = await fetch(url);
  assert.equal(res.status, 200, url);
  return Buffer.from(await res.arrayBuffer());
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
async function published(v: string, name: string): Promise<string> {
  const list = (await get(`${RELEASES}/v${v}/SHA256SUMS`)).toString('utf8');
  const line = list.split('\n').find((l) => l.endsWith(name));
  assert.ok(line, `${name} is not in SHA256SUMS`);
  return line.slice(0, 64);
}

/** Runs an expression in the app's page over the DevTools protocol. */
async function evaluate(expression: string): Promise<unknown> {
  const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as {
    type: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = pages.find((p) => p.type === 'page');
  if (!page) return undefined;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      ws.onerror = () => reject(new Error('DevTools connection failed'));
      ws.onopen = () =>
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } }));
      ws.onmessage = (m) => resolve(JSON.parse(String(m.data)).result?.result?.value);
    });
  } finally {
    ws.close();
  }
}

test('K-13 a released copy updates itself from GitHub and starts again', {
  skip: FROM ? false : 'set DUCKVERT_TEST_UPDATE_FROM=<version> (needs the network, 400 MB)',
  timeout: 900_000,
}, async (t) => {
  const latest = JSON.parse((await get(UPDATE_API_URL)).toString('utf8')) as { tag_name: string };
  const to = latest.tag_name.slice(1);
  const dir = await tempDir(t);
  const userData = await tempDir(t);
  const name = isAbsolute(FROM) ? basename(FROM) : FILE(FROM);
  const body = isAbsolute(FROM) ? readFileSync(FROM) : await get(`${RELEASES}/v${FROM}/${name}`);
  if (!isAbsolute(FROM)) assert.equal(sha(body), await published(FROM, name));
  const file = join(dir, process.platform === 'linux' ? 'Duckvert.AppImage' : name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);

  let program = file;
  if (process.platform === 'win32') {
    const target = join(dir, 'app');
    assert.equal(spawnSync(file, ['/S', `/D=${target}`], { timeout: 300_000 }).status, 0);
    program = join(target, 'Duckvert.exe');
  } else if (process.platform === 'darwin') {
    const mnt = join(dir, 'mnt');
    mkdirSync(mnt);
    assert.equal(
      spawnSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mnt, file]).status,
      0,
    );
    cpSync(join(mnt, 'Duckvert.app'), join(dir, 'Apps', 'Duckvert.app'), {
      recursive: true,
      verbatimSymlinks: true,
    });
    spawnSync('hdiutil', ['detach', mnt]);
    program = join(dir, 'Apps', 'Duckvert.app', 'Contents', 'MacOS', 'Duckvert');
  }

  const logs = [join(userData, 'logs', 'main.log')];
  // The Windows installer starts the new version through Explorer, without this environment.
  if (process.platform === 'win32')
    logs.push(join(process.env.APPDATA ?? '', 'Duckvert', 'logs', 'main.log'));
  const log = () =>
    logs
      .filter((l) => existsSync(l))
      .map((l) => `== ${l}\n${readFileSync(l, 'utf8')}`)
      .join('\n');

  // This test ends by killing the app. macOS remembers that, and at the next start asks whether to
  // reopen the windows and waits for an answer, unless the app was started with this setting.
  const noPrompt = process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [];
  const child = spawn(program, [`--remote-debugging-port=${PORT}`, ...noPrompt], {
    env: { ...process.env, DUCKVERT_USER_DATA: userData, XDG_DATA_HOME: join(userData, 'xdg') },
    stdio: 'ignore',
  });
  try {
    // The automatic check runs 10 s after the start and shows the banner.
    const button = "document.querySelector('.update-banner button.primary')";
    let label: unknown;
    for (let i = 0; i < 60 && !label; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      label = await evaluate(`${button}?.textContent`).catch(() => undefined);
    }
    assert.equal(label, UI.update.installRestart, 'the update was not offered');
    await evaluate(`${button}.click()`);
    const gone = () => child.exitCode !== null || child.signalCode !== null;
    assert.ok(await waitFor(gone, 400_000, 500), 'the old copy did not quit');
    const opened = () =>
      log().split(`Duckvert ${to} starting`)[1]?.includes('window created') ?? false;
    assert.ok(await waitFor(opened, 180_000, 500), `${to} did not open its window`);
    if (process.platform === 'linux')
      assert.equal(sha(readFileSync(file)), await published(to, FILE(to)));
  } finally {
    t.diagnostic(log());
    if (process.platform === 'win32') {
      const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
      spawnSync(join(system, 'taskkill.exe'), ['/F', '/IM', 'Duckvert.exe', '/T']);
      const target = join(dir, 'app');
      spawnSync(join(target, 'Uninstall Duckvert.exe'), ['/S', `_?=${target}`]);
    } else spawnSync('pkill', ['-f', dir]);
  }
});
