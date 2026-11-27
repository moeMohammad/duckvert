// K-11: `npm run app:install` puts the packaged app in the user's app menu, and
// `app:uninstall` takes out everything it wrote. Run against a throw-away home folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readableMimeTypes } from '../../src/main/shell-integration/catalogue.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { tempDir } from '../helpers/temp.ts';

const SCRIPT = join(REPO_ROOT, 'scripts', 'install-local.mjs');
const built = existsSync(join(REPO_ROOT, 'dist', 'linux-unpacked', 'duckvert'));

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
    process.platform !== 'linux'
      ? 'Linux only (macOS copies Duckvert.app to ~/Applications; not run here)'
      : built
        ? false
        : 'no dist/linux-unpacked; run npm run app:install or electron-builder --dir',
}, async (t) => {
  const home = await tempDir(t);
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
