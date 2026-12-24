import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { XMLValidator } from 'fast-xml-parser';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { FORMATS } from '../../shared/formats.ts';
import {
  ENTRY_LABEL,
  readableExtensions,
  readableFormats,
  readableMimeTypes,
} from './catalogue.ts';
import { createIntegrationService } from './index.ts';
import {
  createLinuxIntegration,
  dataHome,
  desktopExecArg,
  linuxArtefacts,
  linuxExecutable,
  linuxPaths,
} from './linux.ts';
import {
  appBundle,
  createMacIntegration,
  documentWflow,
  macArtefacts,
  workflowPath,
} from './macos.ts';
import type { ShellIntegration } from './types.ts';
import {
  appliesTo,
  commandValue,
  createWindowsIntegration,
  installArgs,
  statusArgs,
  uninstallArgs,
  VERB_KEY,
} from './windows.ts';

const ODD = 'C:\\Program Files\\Duck & Co\\Dückvert\\Duckvert.exe';

test('U-SHL-01 Windows: reg.exe argument lists; the command quotes the executable and %1', () => {
  const exe = 'C:\\Users\\u\\AppData\\Local\\Programs\\Duckvert\\Duckvert.exe';
  const args = installArgs(exe);
  assert.deepEqual(args[0], ['add', VERB_KEY, '/ve', '/t', 'REG_SZ', '/d', ENTRY_LABEL, '/f']);
  assert.deepEqual(args.find((a) => a.includes('MultiSelectModel'))?.slice(-3), [
    '/d',
    'Player',
    '/f',
  ]);
  const command = args.find((a) => a[1] === `${VERB_KEY}\\command`);
  assert.deepEqual(command, [
    'add',
    `${VERB_KEY}\\command`,
    '/ve',
    '/t',
    'REG_SZ',
    '/d',
    `"${exe}" "%1"`,
    '/f',
  ]);
  assert.deepEqual(uninstallArgs(), ['delete', VERB_KEY, '/f']);
  assert.deepEqual(statusArgs(), ['query', `${VERB_KEY}\\command`, '/ve']);
  assert.equal(VERB_KEY, 'HKCU\\Software\\Classes\\*\\shell\\Duckvert');
});

test('U-SHL-02 Windows: AppliesTo lists every readable extension and nothing else', () => {
  const value = appliesTo();
  const listed = value.split(' OR ').map((p) => p.replace('System.FileExtension:=.', ''));
  const expected = new Set(
    readableFormats()
      .flatMap((id) => FORMATS[id]?.extensions ?? [])
      .map((e) => e.toLowerCase()),
  );
  assert.deepEqual(new Set(listed), expected);
  assert.equal(listed.length, expected.size, 'no duplicates');
  for (const e of ['png', 'jpg', 'jpeg', 'mp4', 'docx', 'pdf', 'csv', 'md'])
    assert.ok(listed.includes(e), e);
  // Formats nothing reads are not offered.
  for (const id of Object.keys(FORMATS))
    if (!readableFormats().includes(id))
      for (const e of FORMATS[id]?.extensions ?? [])
        assert.ok(!listed.includes(e) || expected.has(e), e);
});

test('U-SHL-03 Windows: an executable path with spaces, & and non-ASCII is written as it is', async () => {
  const calls: string[][] = [];
  const w = createWindowsIntegration({
    env: {},
    execPath: ODD,
    reg: async (args) => {
      calls.push(args);
      return { code: 0, stdout: `    (Default)    REG_SZ    ${commandValue(ODD)}\r\n` };
    },
  });
  await w.install();
  assert.ok(calls.some((a) => a.includes(`"${ODD}" "%1"`)));
  assert.ok(calls.some((a) => a.includes(`"${ODD}",0`)));
  assert.equal((await w.status()).enabled, true);
});

test('U-SHL-04 macOS: the workflow bundle has the expected files, valid plists, and the app escaped', () => {
  const home = '/Users/u';
  const exec = "/Applications/Duck & 'Co'.app/Contents/MacOS/Duckvert";
  const files = macArtefacts(home, exec);
  const root = workflowPath(home);
  assert.equal(root, `/Users/u/Library/Services/${ENTRY_LABEL}.workflow`);
  assert.deepEqual(
    files.map((f) => f.path),
    [posix.join(root, 'Contents', 'Info.plist'), posix.join(root, 'Contents', 'document.wflow')],
  );
  for (const f of files) assert.equal(XMLValidator.validate(f.content), true, f.path);
  assert.equal(appBundle(exec), "/Applications/Duck & 'Co'.app");
  const wflow = documentWflow(appBundle(exec));
  // Shell-quoted for /bin/sh, then XML-escaped.
  assert.ok(
    wflow.includes(`open -a '/Applications/Duck &amp; '\\''Co'\\''.app' &quot;$@&quot;`),
    wflow,
  );
  assert.match(files[0]?.content ?? '', /<string>runWorkflowAsService<\/string>/);
});

test('U-SHL-05 Linux: service menu, Nautilus script and Nemo action contents', async (t) => {
  const data = await tempDir(t);
  for (const d of ['dolphin', 'nautilus', 'nemo']) mkdirSync(join(data, d));
  const exe = '/opt/Duckvert/duckvert';
  const li = createLinuxIntegration({
    env: { XDG_DATA_HOME: data },
    home: '/home/u',
    execPath: exe,
  });
  await li.install();
  const p = linuxPaths(data);
  const dolphin = readFileSync(p.dolphin, 'utf8');
  assert.match(dolphin, /^\[Desktop Entry\]\nType=Service\n/);
  assert.ok(dolphin.includes(`MimeType=${readableMimeTypes().join(';')};`));
  assert.ok(dolphin.includes(`Name=${ENTRY_LABEL}`));
  assert.ok(dolphin.includes('Exec="/opt/Duckvert/duckvert" %F'));
  const dolphinKf5 = readFileSync(p.dolphinKf5, 'utf8');
  assert.match(
    dolphinKf5,
    /^\[Desktop Entry\]\nType=Service\nX-KDE-ServiceTypes=KonqPopupMenu\/Plugin\n/,
  );
  assert.ok(dolphinKf5.includes('Exec="/opt/Duckvert/duckvert" %F'));
  assert.equal((await li.status()).detail, 'Installed for 3 file managers.');
  const nautilus = readFileSync(p.nautilus, 'utf8');
  assert.match(nautilus, /^#!\/bin\/sh\n/);
  assert.ok(
    nautilus.includes(`exec '/opt/Duckvert/duckvert' $NAUTILUS_SCRIPT_SELECTED_FILE_PATHS`),
  );
  const nemo = readFileSync(p.nemo, 'utf8');
  assert.match(nemo, /^\[Nemo Action\]\n/);
  assert.ok(nemo.includes(`Extensions=${readableExtensions().join(';')};`));
  assert.ok(nemo.includes('Selection=notnone'));
  // Dolphin and Nautilus run these only when they are executable. Windows has no execute bit.
  if (process.platform !== 'win32') {
    assert.equal(statSync(p.dolphin).mode & 0o111, 0o111);
    assert.equal(statSync(p.dolphinKf5).mode & 0o111, 0o111);
    assert.equal(statSync(p.nautilus).mode & 0o111, 0o111);
  }
});

test('U-SHL-06 Linux: each file is written only if that file manager folder exists', () => {
  const exists = (want: string[]) => (p: string) => want.some((w) => p.endsWith(`/${w}`));
  const names = (want: string[]) =>
    linuxArtefacts({ exe: '/x', data: '/d', exists: exists(want) }).map((a) => a.path);
  assert.deepEqual(names([]), []);
  assert.deepEqual(names(['nautilus']), [linuxPaths('/d').nautilus]);
  assert.deepEqual(names(['kio', 'nemo']), [linuxPaths('/d').dolphin, linuxPaths('/d').nemo]);
  assert.deepEqual(names(['kservices5']), [linuxPaths('/d').dolphinKf5]);
  assert.deepEqual(names(['dolphin', 'kio']), [linuxPaths('/d').dolphin]);
  assert.deepEqual(names(['dolphin']), [linuxPaths('/d').dolphin, linuxPaths('/d').dolphinKf5]);
});

test('U-SHL-07 Linux AppImage: the executable path comes from APPIMAGE', () => {
  assert.equal(
    linuxExecutable({ APPIMAGE: '/home/u/Apps/Duckvert.AppImage' }, '/tmp/.mount_Duck/duckvert'),
    '/home/u/Apps/Duckvert.AppImage',
  );
  assert.equal(linuxExecutable({}, '/opt/Duckvert/duckvert'), '/opt/Duckvert/duckvert');
  assert.equal(dataHome({ XDG_DATA_HOME: '/x/share' }, '/home/u'), '/x/share');
  assert.equal(dataHome({ XDG_DATA_HOME: 'relative' }, '/home/u'), '/home/u/.local/share');
});

test('U-SHL-08 Linux: an executable path with spaces and specials is quoted per desktop-entry rules', () => {
  assert.equal(desktopExecArg('/opt/My Apps/duckvert'), '"/opt/My Apps/duckvert"');
  // `"`, `` ` ``, `$` and `\` are escaped, then backslashes doubled for the string rule; % doubled.
  assert.equal(desktopExecArg('/a"b'), '"/a\\\\"b"');
  assert.equal(desktopExecArg('/a$b`c'), '"/a\\\\$b\\\\`c"');
  assert.equal(desktopExecArg('/a\\b'), '"/a\\\\\\\\b"');
  assert.equal(desktopExecArg('/50%/x'), '"/50%%/x"');
});

/** Files (not folders) under root, relative. */
function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true })
    .map(String)
    .filter((p) => statSync(join(root, p)).isFile())
    .sort();
}

async function roundTrip(make: (root: string) => ShellIntegration, root: string) {
  const before = filesUnder(root);
  const integration = make(root);
  await integration.install();
  assert.equal((await integration.status()).enabled, true);
  assert.ok(filesUnder(root).length > before.length);
  await integration.uninstall();
  await integration.uninstall();
  assert.equal((await integration.status()).enabled, false);
  assert.deepEqual(filesUnder(root), before);
}

test('U-SHL-09 uninstall removes exactly what install wrote; twice is fine', async (t) => {
  const data = await tempDir(t);
  for (const d of ['kio', 'nautilus', 'nemo']) mkdirSync(join(data, d));
  const linux = (root: string) =>
    createLinuxIntegration({ env: { XDG_DATA_HOME: root }, home: '/h', execPath: '/x' });
  await roundTrip(linux, data);
  // Only the file manager folders we started with (and the empty ones install made) remain.
  for (const f of Object.values(linuxPaths(data))) assert.equal(existsSync(f), false, f);
  const home = await tempDir(t);
  await roundTrip(
    (h) =>
      createMacIntegration({
        home: h,
        execPath: '/Applications/Duckvert.app/Contents/MacOS/Duckvert',
      }),
    home,
  );
  assert.equal(existsSync(workflowPath(home)), false);
  const keys = new Map<string, string>();
  const reg = async (args: string[]) => {
    const [verb, key] = args;
    if (verb === 'add')
      keys.set(`${key}|${args[2] === '/ve' ? '' : args[3]}`, args[args.indexOf('/d') + 1] ?? '');
    if (verb === 'delete') {
      const had = [...keys.keys()].some((k) => k.startsWith(key ?? ''));
      for (const k of [...keys.keys()]) if (k.startsWith(key ?? '')) keys.delete(k);
      return { code: had ? 0 : 1, stdout: '' };
    }
    if (verb === 'query') {
      const v = keys.get(`${key}|`);
      return v
        ? { code: 0, stdout: `    (Default)    REG_SZ    ${v}\r\n` }
        : { code: 1, stdout: '' };
    }
    return { code: 0, stdout: '' };
  };
  const win = createWindowsIntegration({ env: {}, execPath: 'C:\\D\\Duckvert.exe', reg });
  await win.install();
  assert.equal((await win.status()).enabled, true);
  await win.uninstall();
  await win.uninstall();
  assert.equal(keys.size, 0);
  assert.equal((await win.status()).enabled, false);
});

test('U-SHL-10 status is enabled only when every artefact exists and points at this executable', async (t) => {
  const data = await tempDir(t);
  for (const d of ['nautilus', 'nemo']) mkdirSync(join(data, d));
  const at = (execPath: string) =>
    createLinuxIntegration({ env: { XDG_DATA_HOME: data }, home: '/h', execPath });
  await at('/opt/a/duckvert').install();
  assert.equal((await at('/opt/a/duckvert').status()).enabled, true);
  assert.equal((await at('/opt/b/duckvert').status()).enabled, false, 'another executable');
  const { rmSync } = await import('node:fs');
  rmSync(linuxPaths(data).nemo);
  assert.equal((await at('/opt/a/duckvert').status()).enabled, false, 'one file missing');
});

test('U-SHL-11 a changed executable path makes start-up install again', async (t) => {
  const data = await tempDir(t);
  mkdirSync(join(data, 'nautilus'));
  const at = (execPath: string) =>
    createLinuxIntegration({ env: { XDG_DATA_HOME: data }, home: '/h', execPath });
  await at('/old/duckvert').install();
  const service = createIntegrationService({
    integration: at('/new/duckvert'),
    enabled: () => true,
    setEnabled: async () => {},
  });
  assert.equal((await service.status()).enabled, false);
  await service.sync();
  assert.equal((await service.status()).enabled, true);
  assert.ok(readFileSync(linuxPaths(data).nautilus, 'utf8').includes("'/new/duckvert'"));
  // Turning the setting off at start removes it.
  const off = createIntegrationService({
    integration: at('/new/duckvert'),
    enabled: () => false,
    setEnabled: async () => {},
  });
  await off.sync();
  assert.equal(existsSync(linuxPaths(data).nautilus), false);
});

test('U-SHL-12 a failed write is reported in detail and does not throw', async (t) => {
  const data = await tempDir(t);
  mkdirSync(join(data, 'nautilus'));
  // A file where the scripts folder must go makes the write fail on every OS and for root;
  // a read-only folder does not (Windows ignores folder permission bits, root ignores all).
  writeFileSync(join(data, 'nautilus', 'scripts'), '');
  const service = createIntegrationService({
    integration: createLinuxIntegration({
      env: { XDG_DATA_HOME: data },
      home: '/h',
      execPath: '/x',
    }),
    enabled: () => true,
    setEnabled: async () => {},
  });
  await service.sync();
  const s = await service.status();
  assert.equal(s.enabled, false);
  assert.match(s.detail, /Adding the entry failed/);
  const unsupported = createIntegrationService({
    integration: null,
    enabled: () => true,
    setEnabled: async () => {},
  });
  await unsupported.sync();
  assert.equal((await unsupported.status()).supported, false);
});
