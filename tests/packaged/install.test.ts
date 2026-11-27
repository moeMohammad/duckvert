// K-08: the Linux installers in clean containers, and the AppImage without FUSE. The container
// part downloads images and the packages' dependencies, so it runs only when asked
// (DUCKVERT_TEST_CONTAINERS=1) and when podman or docker is installed.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../helpers/paths.ts';
import { waitFor } from '../helpers/process.ts';
import { tempDir } from '../helpers/temp.ts';

const DIST = join(REPO_ROOT, 'dist');
const files = existsSync(DIST) ? readdirSync(DIST) : [];
const rpm = files.find((f) => f.endsWith('.rpm'));
const deb = files.find((f) => f.endsWith('.deb'));
const appImage = files.find((f) => f.endsWith('.AppImage'));
const runtime = ['podman', 'docker'].find((c) => spawnSync(c, ['--version']).status === 0);
const containers =
  process.platform !== 'linux'
    ? 'Linux only'
    : process.env.DUCKVERT_TEST_CONTAINERS !== '1'
      ? 'set DUCKVERT_TEST_CONTAINERS=1 (downloads container images and dependencies)'
      : !runtime
        ? 'needs podman or docker'
        : false;

function inContainer(image: string, script: string): { status: number | null; output: string } {
  const r = spawnSync(
    runtime ?? 'podman',
    ['run', '--rm', '-v', `${DIST}:/dist:ro,Z`, image, 'sh', '-ec', script],
    { encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  return { status: r.status, output: `${r.stdout}\n${r.stderr}`.slice(-4000) };
}

// The same checks for both package formats: installed files, desktop entry with the MIME
// list, icon, then a clean removal.
const CHECKS = `
test -x /opt/Duckvert/duckvert
test -f /opt/Duckvert/resources/app.asar
test -x /opt/Duckvert/resources/ffmpeg/bin/ffmpeg
grep -q '^MimeType=.*image/png' /usr/share/applications/duckvert.desktop
ls /usr/share/icons/hicolor/*/apps/duckvert.png >/dev/null
`;
const GONE = `
test ! -e /opt/Duckvert
test ! -e /usr/share/applications/duckvert.desktop
`;

test('K-08 the rpm installs and uninstalls cleanly in a Fedora container', {
  skip: containers || (rpm ? false : 'no .rpm in dist/; run npm run dist'),
}, () => {
  const r = inContainer(
    'registry.fedoraproject.org/fedora:latest',
    `dnf -y -q install /dist/${rpm}\n${CHECKS}\ndnf -y -q remove duckvert\n${GONE}\necho OK`,
  );
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /OK/);
});

test('K-08 the deb installs and uninstalls cleanly in a Debian container', {
  skip: containers || (deb ? false : 'no .deb in dist/; run npm run dist'),
}, () => {
  const r = inContainer(
    'docker.io/library/debian:stable-slim',
    `export DEBIAN_FRONTEND=noninteractive\napt-get -qq update\napt-get -y -qq install /dist/${deb} >/dev/null\n${CHECKS}\napt-get -y -qq purge duckvert >/dev/null\n${GONE}\necho OK`,
  );
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /OK/);
});

test('K-08 the AppImage starts without FUSE through extract-and-run', {
  skip:
    process.platform !== 'linux'
      ? 'Linux only'
      : !appImage
        ? 'no AppImage in dist/; run npm run dist'
        : !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
          ? 'needs a display (xvfb-run on CI)'
          : false,
}, async (t) => {
  const userData = await tempDir(t);
  const child = spawn(join(DIST, appImage ?? ''), ['--appimage-extract-and-run'], {
    env: {
      ...process.env,
      APPIMAGE_EXTRACT_AND_RUN: '1',
      DUCKVERT_USER_DATA: userData,
      XDG_DATA_HOME: join(userData, 'xdg'),
    },
    stdio: 'ignore',
  });
  t.after(() => {
    child.kill('SIGKILL');
  });
  const log = join(userData, 'logs', 'main.log');
  const started = await waitFor(
    () => existsSync(log) && readFileSync(log, 'utf8').includes('starting'),
    60_000,
    250,
  );
  assert.ok(started, 'no start-up line in the log');
});
