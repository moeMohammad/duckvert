// K-08: the Linux installers in clean containers, and the AppImage without FUSE. The container
// part downloads images and the packages' dependencies, so it runs only when asked
// (DUCKVERT_TEST_CONTAINERS=1) and when podman or docker is installed.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run as runCmd } from '../../src/converters/lib/spawn.ts';
import { extractMac } from '../../src/main/engines/libreoffice/platform-mac.ts';
import { applyUpdate, leftoverPattern, nsisArgs } from '../../src/main/update/platform-update.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { killTreeAndWait, waitFor } from '../helpers/process.ts';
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

function inContainer(
  image: string,
  script: string,
): { status: number | null; stdout: string; output: string } {
  const r = spawnSync(
    runtime ?? 'podman',
    ['run', '--rm', '-v', `${DIST}:/dist:ro,Z`, image, 'sh', '-ec', script],
    { encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  // Package managers write progress to stderr; keep its tail for failures only.
  return { status: r.status, stdout: r.stdout, output: `${r.stdout}\n${r.stderr}`.slice(-4000) };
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
  assert.match(r.stdout, /^OK$/m);
});

test('K-08 the deb installs and uninstalls cleanly in a Debian container', {
  skip: containers || (deb ? false : 'no .deb in dist/; run npm run dist'),
}, () => {
  const r = inContainer(
    'docker.io/library/debian:stable-slim',
    `export DEBIAN_FRONTEND=noninteractive\napt-get -qq update\napt-get -y -qq install /dist/${deb} >/dev/null\n${CHECKS}\napt-get -y -qq purge duckvert >/dev/null\n${GONE}\necho OK`,
  );
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /^OK$/m);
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

const exe = files.find((f) => f.endsWith('.exe'));
const dmg = files.find((f) => f.endsWith('.dmg'));

test('K-09 Windows: silent per-user install and uninstall; the right-click key goes with it', {
  skip:
    process.platform !== 'win32'
      ? 'Windows only'
      : !exe
        ? 'no installer in dist/; run npm run dist'
        : false,
}, async (t) => {
  const target = await tempDir(t);
  const reg = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\reg.exe`;
  const key = 'HKCU\\Software\\Classes\\*\\shell\\Duckvert';
  const install = spawnSync(join(DIST, exe ?? ''), ['/S', `/D=${target}`], { timeout: 300_000 });
  assert.equal(install.status, 0);
  const app = join(target, 'Duckvert.exe');
  assert.ok(existsSync(app));
  // The installed app adds its right-click entry on first start.
  const userData = await tempDir(t);
  const child = spawn(app, [], {
    env: { ...process.env, DUCKVERT_USER_DATA: userData },
    stdio: 'ignore',
  });
  const added = await waitFor(() => spawnSync(reg, ['query', key]).status === 0, 30_000, 250);
  await killTreeAndWait(child);
  assert.ok(added, 'the entry was not added');
  const uninstaller = join(target, 'Uninstall Duckvert.exe');
  const removed = spawnSync(uninstaller, ['/S', `_?=${target}`], { timeout: 300_000 });
  assert.equal(removed.status, 0);
  assert.ok(!existsSync(app), 'the app is still there');
  assert.notEqual(spawnSync(reg, ['query', key]).status, 0, 'the right-click key is still there');
});

test('K-12 in-app update replaces a real running copy and relaunches cleanly', {
  skip:
    process.platform === 'darwin'
      ? dmg
        ? false
        : 'no .dmg in dist/; run npm run dist'
      : process.platform === 'linux'
        ? !appImage
          ? 'no AppImage in dist/; run npm run dist'
          : !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
            ? 'needs a display (xvfb-run on CI)'
            : false
        : process.platform === 'win32'
          ? exe
            ? false
            : 'no installer in dist/; run npm run dist'
          : 'unsupported platform',
}, async (t) => {
  if (process.platform === 'darwin') {
    const built = ['mac-arm64', 'mac', 'mac-universal']
      .map((d) => join(DIST, d, 'Duckvert.app'))
      .find((p) => existsSync(p));
    const appsDir = join(await tempDir(t), 'Applications');
    mkdirSync(appsDir, { recursive: true });
    const bundle = join(appsDir, 'Duckvert.app');
    if (built) {
      cpSync(built, bundle, { recursive: true, verbatimSymlinks: true });
    } else {
      await extractMac(
        join(DIST, dmg ?? ''),
        appsDir,
        join(await tempDir(t), 'mnt'),
        new AbortController().signal,
        runCmd,
        'Duckvert.app',
      );
    }
    const exePath = join(bundle, 'Contents', 'MacOS', 'Duckvert');
    const ud1 = await tempDir(t);
    const first = spawn(exePath, [], {
      env: { ...process.env, DUCKVERT_USER_DATA: ud1 },
      stdio: 'ignore',
    });
    const log1 = join(ud1, 'logs', 'main.log');
    try {
      // Wait for window creation so updateService.start() has already run its startup
      // readdirSync scan of appsDir before applyUpdate creates .duckvert-update-*.
      const up1 = await waitFor(
        () => existsSync(log1) && readFileSync(log1, 'utf8').includes('window created'),
        30_000,
        200,
      );
      assert.ok(up1, 'initial Duckvert.app did not start');
      await new Promise((r) => setTimeout(r, 200));
      let relaunched = false;
      let quitCalled = false;
      await applyUpdate('mac-bundle', join(DIST, dmg ?? ''), {
        execPath: exePath,
        env: process.env,
        spawnDetached: async () => {},
        extractMac: (d, target, work, appName) =>
          extractMac(d, target, work, new AbortController().signal, runCmd, appName),
        mkdtemp,
        rename,
        chmod,
        relaunch: () => {
          relaunched = true;
        },
        quit: () => {
          quitCalled = true;
        },
      });
      assert.ok(relaunched && quitCalled, 'applyUpdate did not request relaunch and quit');
      assert.ok(
        readdirSync(appsDir).some((n) => leftoverPattern(n)),
        'expected .duckvert-update-* folder beside bundle before restart',
      );
    } finally {
      await killTreeAndWait(first);
    }
    // Verify the replaced bundle passes ad-hoc signature verification and starts cleanly,
    // cleaning up the leftover .duckvert-update-* folder on start-up.
    const verify = spawnSync('codesign', ['--verify', '--deep', bundle], { encoding: 'utf8' });
    assert.equal(verify.status, 0, verify.stderr);
    const ud2 = await tempDir(t);
    const second = spawn(exePath, [], {
      env: { ...process.env, DUCKVERT_USER_DATA: ud2 },
      stdio: 'ignore',
    });
    try {
      const log2 = join(ud2, 'logs', 'main.log');
      const up2 = await waitFor(
        () => existsSync(log2) && readFileSync(log2, 'utf8').includes('starting'),
        30_000,
        200,
      );
      assert.ok(up2, 'replaced Duckvert.app did not start');
      const cleaned = await waitFor(
        () => !readdirSync(appsDir).some((n) => leftoverPattern(n)),
        15_000,
        200,
      );
      assert.ok(cleaned, 'leftover .duckvert-update-* folder was not cleaned up at start-up');
    } finally {
      await killTreeAndWait(second);
    }
    return;
  }

  if (process.platform === 'linux') {
    const dir = await tempDir(t);
    const current = join(dir, 'Duckvert.AppImage');
    const staged = join(dir, '.Duckvert-next.AppImage');
    copyFileSync(join(DIST, appImage ?? ''), current);
    copyFileSync(join(DIST, appImage ?? ''), staged);
    await chmod(current, 0o755);
    const ud1 = await tempDir(t);
    const first = spawn(current, ['--appimage-extract-and-run'], {
      env: {
        ...process.env,
        APPIMAGE: current,
        APPIMAGE_EXTRACT_AND_RUN: '1',
        DUCKVERT_USER_DATA: ud1,
        XDG_DATA_HOME: join(ud1, 'xdg'),
      },
      stdio: 'ignore',
    });
    try {
      const log1 = join(ud1, 'logs', 'main.log');
      const up1 = await waitFor(
        () => existsSync(log1) && readFileSync(log1, 'utf8').includes('starting'),
        60_000,
        250,
      );
      assert.ok(up1, 'initial AppImage did not start');
      let relaunchTarget: string | undefined;
      await applyUpdate('appimage', staged, {
        execPath: current,
        env: { ...process.env, APPIMAGE: current },
        spawnDetached: async () => {},
        extractMac: async () => {},
        mkdtemp,
        rename,
        chmod,
        relaunch: (p) => {
          relaunchTarget = p;
        },
        quit: () => {},
      });
      assert.equal(relaunchTarget, current);
      assert.equal(existsSync(staged), false, 'staged AppImage should be renamed over the old one');
    } finally {
      await killTreeAndWait(first);
    }
    const ud2 = await tempDir(t);
    const second = spawn(current, ['--appimage-extract-and-run'], {
      env: {
        ...process.env,
        APPIMAGE: current,
        APPIMAGE_EXTRACT_AND_RUN: '1',
        DUCKVERT_USER_DATA: ud2,
        XDG_DATA_HOME: join(ud2, 'xdg'),
      },
      stdio: 'ignore',
    });
    try {
      const log2 = join(ud2, 'logs', 'main.log');
      const up2 = await waitFor(
        () => existsSync(log2) && readFileSync(log2, 'utf8').includes('starting'),
        60_000,
        250,
      );
      assert.ok(up2, 'replaced AppImage did not start');
    } finally {
      await killTreeAndWait(second);
    }
    return;
  }

  // Windows: install, start, run the installer with the exact updater flags (/S --updated
  // --force-run), confirm the running copy closes and the updated copy starts, then uninstall.
  const target = await tempDir(t);
  const installer = join(DIST, exe ?? '');
  const install = spawnSync(installer, ['/S', `/D=${target}`], { timeout: 300_000 });
  assert.equal(install.status, 0);
  const app = join(target, 'Duckvert.exe');
  assert.ok(existsSync(app));
  const userData = await tempDir(t);
  const log = join(userData, 'logs', 'main.log');
  // StdUtils.ExecShellAsUser launches the Start menu shortcut via Explorer, so the relaunched
  // copy uses the default userData folder rather than inheriting DUCKVERT_USER_DATA.
  const defaultLog = join(
    process.env.APPDATA ??
      join(process.env.USERPROFILE ?? 'C:\\Users\\Default', 'AppData', 'Roaming'),
    'Duckvert',
    'logs',
    'main.log',
  );
  const countStarts = (p: string) =>
    existsSync(p) ? (readFileSync(p, 'utf8').match(/Duckvert .* starting/g)?.length ?? 0) : 0;
  const defaultBefore = countStarts(defaultLog);
  const first = spawn(app, [], {
    env: { ...process.env, DUCKVERT_USER_DATA: userData },
    stdio: 'ignore',
  });
  const firstExited = new Promise<void>((r) => first.once('exit', () => r()));
  try {
    assert.ok(
      await waitFor(
        () => existsSync(log) && readFileSync(log, 'utf8').includes('window created'),
        30_000,
        250,
      ),
      'initial Duckvert.exe did not open its window',
    );
    const updated = spawnSync(installer, nsisArgs(), {
      env: { ...process.env, DUCKVERT_USER_DATA: userData },
      timeout: 300_000,
    });
    assert.equal(updated.status, 0, 'NSIS update failed');
    await Promise.race([firstExited, new Promise((r) => setTimeout(r, 15_000))]);
    assert.ok(
      first.exitCode !== null || first.signalCode !== null,
      'initial Duckvert.exe was not closed by /S --updated --force-run',
    );
    assert.ok(
      await waitFor(
        () => countStarts(log) >= 2 || countStarts(defaultLog) > defaultBefore,
        30_000,
        250,
      ),
      'updated Duckvert.exe did not relaunch after /S --updated --force-run',
    );
  } finally {
    const taskkill = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\taskkill.exe`;
    spawnSync(taskkill, ['/F', '/IM', 'Duckvert.exe', '/T'], { stdio: 'ignore' });
    await killTreeAndWait(first);
    const uninstaller = join(target, 'Uninstall Duckvert.exe');
    if (existsSync(uninstaller)) {
      spawnSync(uninstaller, ['/S', `_?=${target}`], { timeout: 300_000 });
    }
  }
});
