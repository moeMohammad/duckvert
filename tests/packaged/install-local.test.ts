// K-11: `npm run app:install` puts the packaged app in the user's app menu, and
// `app:uninstall` takes out everything it wrote. Run against a throw-away home folder.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readableMimeTypes } from '../../src/main/shell-integration/catalogue.ts';
import { documentWflow, workflowPath } from '../../src/main/shell-integration/macos.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { killTreeAndWait, waitFor } from '../helpers/process.ts';
import { tempDir } from '../helpers/temp.ts';

const SCRIPT = join(REPO_ROOT, 'scripts', 'install-local.mjs');
const version = (
  JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }
).version;
const builtLinux = existsSync(join(REPO_ROOT, 'dist', 'linux-unpacked', 'duckvert'));
const builtMac = ['mac-arm64', 'mac', 'mac-universal'].some((d) =>
  existsSync(join(REPO_ROOT, 'dist', d, 'Duckvert.app')),
);
const builtWin = existsSync(join(REPO_ROOT, 'dist', `Duckvert-${version}-x64.exe`));

function run(home: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, '--no-package', ...args], {
    env: { ...process.env, HOME: home, XDG_DATA_HOME: join(home, '.local', 'share') },
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test('K-11 app:install adds the app to the menu for this user, and app:uninstall removes it', {
  skip:
    process.platform === 'linux'
      ? builtLinux
        ? false
        : 'no dist/linux-unpacked; run npm run app:install or electron-builder --dir'
      : process.platform === 'darwin'
        ? builtMac
          ? false
          : 'no dist/mac-arm64/Duckvert.app; run npm run app:install or electron-builder --dir'
        : process.platform === 'win32'
          ? !builtWin
            ? `no dist/Duckvert-${version}-x64.exe; run npm run dist`
            : process.env.CI !== 'true' && process.env.DUCKVERT_TEST_WIN_INSTALL !== '1'
              ? 'runs in CI (or with DUCKVERT_TEST_WIN_INSTALL=1) so it does not touch a local install'
              : false
          : 'unsupported platform',
}, async (t) => {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const appDir = join(local, 'Programs', 'duckvert');
    const exe = join(appDir, 'Duckvert.exe');
    const reg = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\reg.exe`;
    const key = 'HKCU\\Software\\Classes\\*\\shell\\Duckvert';
    run(homedir());
    assert.ok(existsSync(exe), 'Duckvert.exe missing after app:install');
    const userData = await tempDir(t);
    const child = spawn(exe, [], {
      env: { ...process.env, DUCKVERT_USER_DATA: userData },
      stdio: 'ignore',
    });
    try {
      const added = await waitFor(() => spawnSync(reg, ['query', key]).status === 0, 30_000, 250);
      assert.ok(added, 'right-click entry was not added on first start');
    } finally {
      await killTreeAndWait(child);
    }
    run(homedir(), '--uninstall');
    assert.ok(!existsSync(appDir), 'install folder still exists after app:uninstall');
    assert.notEqual(
      spawnSync(reg, ['query', key]).status,
      0,
      'right-click key still exists after app:uninstall',
    );
    return;
  }
  const home = await tempDir(t);
  if (process.platform === 'darwin') {
    const appDir = join(home, 'Applications', 'Duckvert.app');
    const exe = join(appDir, 'Contents', 'MacOS', 'Duckvert');
    run(home);
    assert.ok(existsSync(exe), 'Duckvert.app executable missing');

    // Installing again replaces the copy cleanly without leaving staging folders.
    run(home);
    assert.ok(existsSync(exe));
    assert.ok(!existsSync(`${appDir}.new`) && !existsSync(`${appDir}.old`));
    assert.ok(!existsSync(join(home, 'Applications', '.Duckvert.app.staging')));

    // A Quick Action pointing at this copy is removed on uninstall.
    const action = workflowPath(home);
    mkdirSync(join(action, 'Contents'), { recursive: true });
    writeFileSync(join(action, 'Contents', 'document.wflow'), documentWflow(appDir));
    run(home, '--uninstall');
    assert.ok(!existsSync(appDir));
    assert.ok(!existsSync(action));

    // A Quick Action pointing at another copy (e.g. /Applications/Duckvert.app) stays.
    run(home);
    mkdirSync(join(action, 'Contents'), { recursive: true });
    writeFileSync(
      join(action, 'Contents', 'document.wflow'),
      documentWflow('/Applications/Duckvert.app'),
    );
    run(home, '--uninstall');
    assert.ok(!existsSync(appDir));
    assert.ok(existsSync(action));
    return;
  }
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  // Something of the user's already in ~/.local/bin under another name stays untouched.
  writeFileSync(join(bin, 'other'), 'mine');
  run(home);

  const exe = join(home, '.local', 'opt', 'duckvert', 'duckvert');
  assert.ok(existsSync(exe));
  const entry = join(home, '.local', 'share', 'applications', 'duckvert.desktop');
  const text = readFileSync(entry, 'utf8');
  assert.match(text, new RegExp(`^Exec="${exe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" %F$`, 'm'));
  assert.match(text, /^Icon=duckvert$/m);
  const mime = /^MimeType=(.*)$/m.exec(text)?.[1]?.split(';').filter(Boolean) ?? [];
  assert.deepEqual(mime.sort(), [...readableMimeTypes()].sort());
  const validate = spawnSync('desktop-file-validate', [entry], { encoding: 'utf8' });
  if (validate.error) t.diagnostic('desktop-file-validate is not installed; entry not validated');
  else assert.equal(validate.status, 0, validate.stdout + validate.stderr);
  for (const size of ['16x16', '48x48', '256x256', '512x512'])
    assert.ok(
      existsSync(join(home, '.local', 'share', 'icons', 'hicolor', size, 'apps', 'duckvert.png')),
    );
  assert.equal(readlinkSync(join(bin, 'duckvert')), exe);

  // Installing again replaces the copy in place.
  run(home);
  assert.ok(existsSync(exe));
  assert.ok(!existsSync(`${exe}.new`) && !existsSync(join(home, '.local', 'opt', 'duckvert.old')));
  assert.ok(!existsSync(join(home, '.local', 'opt', '.duckvert.staging')));

  // The installed app writes its right-click entry on first start; a package's entry for
  // another copy of Duckvert stays.
  const menus = join(home, '.local', 'share', 'kio', 'servicemenus');
  mkdirSync(menus, { recursive: true });
  writeFileSync(join(menus, 'duckvert.desktop'), `Exec="${exe}" %F\n`);
  const nemo = join(home, '.local', 'share', 'nemo', 'actions');
  mkdirSync(nemo, { recursive: true });
  writeFileSync(join(nemo, 'duckvert.nemo_action'), 'Exec="/opt/Duckvert/duckvert" %F\n');

  run(home, '--uninstall');
  assert.ok(!existsSync(join(menus, 'duckvert.desktop')));
  assert.ok(existsSync(join(nemo, 'duckvert.nemo_action')));
  assert.ok(!existsSync(join(home, '.local', 'opt', 'duckvert')));
  assert.ok(!existsSync(entry));
  assert.ok(
    !existsSync(
      join(home, '.local', 'share', 'icons', 'hicolor', '512x512', 'apps', 'duckvert.png'),
    ),
  );
  assert.throws(() => lstatSync(join(bin, 'duckvert')));
  assert.equal(readFileSync(join(bin, 'other'), 'utf8'), 'mine');
});
