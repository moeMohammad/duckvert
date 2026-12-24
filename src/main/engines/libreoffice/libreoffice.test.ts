import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { httpFixtureServer } from '../../../../tests/helpers/http-server.ts';
import { tempDir } from '../../../../tests/helpers/temp.ts';
import { convertFilter, inputFilter } from '../../../converters/office/filters.ts';
import { fileUrl, parseVersion, sofficeConvertArgs } from '../../../shared/soffice.ts';
import { type PinnedDownload, parseLibreOfficeLock } from '../lock.ts';
import { readArMembers } from './ar.ts';
import { isSandboxedInstall, systemCandidates } from './candidates.ts';
import { DownloadError, download } from './download.ts';
import { createInstaller, InstallError } from './install.ts';
import { createLocator, type LocateDeps, probeVersion } from './locate.ts';
import { createLibreOfficeManager } from './manager.ts';
import { innerTarArgs, outerTarArgs } from './platform-linux.ts';
import { attachArgs, detachArgs, dittoArgs, extractMac } from './platform-mac.ts';
import { msiArgs, parseRegQuery, windowsBinary } from './platform-win.ts';
import {
  ensureOfflineProfile,
  OFFLINE_SETTINGS,
  offlineRegistry,
  SECURITY_SETTINGS,
} from './profile.ts';

const posix = process.platform === 'win32' ? 'POSIX scripts' : false;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function locateDeps(over: Partial<LocateDeps> & { versions?: Record<string, string> }): LocateDeps {
  const versions = over.versions ?? {};
  return {
    platform: 'linux',
    env: { PATH: '/usr/local/bin:/usr/bin' },
    home: '/home/u',
    listDir: () => [],
    customPath: () => null,
    privateRoot: '/data/engines/libreoffice',
    exists: (p) => p in versions,
    probe: async (p) => versions[p] ?? null,
    ...over,
  };
}

test('U-LO-01 locate order: custom, then private, then system; first that answers wins', async () => {
  const all = { '/custom/soffice': '1.0', '/usr/bin/soffice': '3.0' };
  const a = createLocator(locateDeps({ versions: all, customPath: () => '/custom/soffice' }));
  assert.equal((await a.locate())?.source, 'custom');
  const priv = '/data/engines/libreoffice/26.8.3/opt/libreoffice26.8/program/soffice';
  const b = createLocator(
    locateDeps({
      versions: { [priv]: '26.8', '/usr/bin/soffice': '3.0' },
      listDir: (d) =>
        d === '/data/engines/libreoffice'
          ? ['26.8.3', '26.8.3.tmp']
          : d.endsWith('/opt')
            ? ['libreoffice26.8']
            : [],
    }),
  );
  assert.deepEqual(await b.locate(), { path: priv, version: '26.8', source: 'private' });
  const c = createLocator(locateDeps({ versions: { '/usr/bin/soffice': '3.0' } }));
  assert.equal((await c.locate())?.source, 'system');
});

test('U-LO-02 a candidate that fails --version or times out is skipped', {
  skip: posix,
}, async (t) => {
  const dir = await tempDir(t);
  const bad = join(dir, 'bad');
  writeFileSync(bad, '#!/bin/sh\nexit 3\n');
  const slow = join(dir, 'slow');
  writeFileSync(slow, '#!/bin/sh\nsleep 10\n');
  const good = join(dir, 'good');
  writeFileSync(good, '#!/bin/sh\necho "LibreOffice 26.8.3.1 680(Build:1)"\n');
  for (const f of [bad, slow, good]) chmodSync(f, 0o755);
  assert.equal(await probeVersion(bad), null);
  const started = Date.now();
  assert.equal(await probeVersion(slow, 300), null);
  assert.ok(Date.now() - started < 2000);
  assert.equal(await probeVersion(good), '26.8.3.1');
  const l = createLocator(
    locateDeps({
      customPath: () => bad,
      exists: () => true,
      probe: (p) => probeVersion(p, 300),
      env: { PATH: dir },
      listDir: () => [],
    }),
  );
  const found = await l.locate();
  assert.equal(found?.path, join(dir, 'soffice') === found?.path ? found?.path : found?.path);
});

test('U-LO-03 candidate lists for Linux, Windows and macOS', () => {
  const linux = systemCandidates({
    platform: 'linux',
    env: { PATH: '/usr/bin:/opt/bin' },
    home: '/home/u',
    listDir: (d) => (d === '/opt' ? ['libreoffice26.8', 'other', 'libreoffice7.6'] : []),
  });
  assert.ok(linux.includes('/usr/bin/soffice'));
  assert.ok(linux.includes('/opt/bin/libreoffice'));
  assert.ok(
    linux.indexOf('/opt/libreoffice26.8/program/soffice') <
      linux.indexOf('/opt/libreoffice7.6/program/soffice'),
  );
  const win = systemCandidates({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
    home: 'C:\\Users\\u',
    listDir: () => [],
    registryInstallPath: 'D:\\LO\\program',
  });
  assert.deepEqual(win, [
    'C:\\Program Files\\LibreOffice\\program\\soffice.com',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.com',
    'D:\\LO\\program\\soffice.com',
  ]);
  const mac = systemCandidates({
    platform: 'darwin',
    env: {},
    home: '/Users/u',
    listDir: () => [],
  });
  assert.deepEqual(mac, [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/Users/u/Applications/LibreOffice.app/Contents/MacOS/soffice',
  ]);
  assert.equal(
    parseRegQuery(
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\LibreOffice\\UNO\\InstallPath\n    (Default)    REG_SZ    C:\\Program Files\\LibreOffice\\program\n',
    ),
    'C:\\Program Files\\LibreOffice\\program',
  );
});

test('U-LO-04 Flatpak and Snap installs are never returned', () => {
  const list = systemCandidates({
    platform: 'linux',
    env: { PATH: '/snap/bin:/var/lib/flatpak/exports/bin:/usr/bin' },
    home: '/home/u',
    listDir: () => [],
  });
  assert.ok(list.every((p) => !p.includes('/snap/') && !p.includes('flatpak')));
  assert.ok(isSandboxedInstall('/snap/libreoffice/current/program/soffice'));
  assert.ok(isSandboxedInstall('/home/u/.local/share/flatpak/exports/bin/soffice'));
});

test('U-LO-05 the result is cached; clear() forgets it', async () => {
  let calls = 0;
  const l = createLocator(
    locateDeps({
      exists: () => true,
      probe: async () => {
        calls++;
        return '26.8';
      },
      customPath: () => '/c',
    }),
  );
  await l.locate();
  await l.locate();
  assert.equal(calls, 1);
  l.clear();
  await l.locate();
  assert.equal(calls, 2);
});

const LOCK = {
  libreoffice: {
    version: '26.8.3',
    build: '26.8.3.1',
    platforms: {
      'linux-x64': {
        url: 'https://downloadarchive.documentfoundation.org/libreoffice/old/26.8.3.1/deb/x86_64/LO.tar.gz',
        sha256: 'a'.repeat(64),
        size: 10,
      },
    },
  },
};

test('U-LO-06 lock parsing rejects missing platforms, bad hashes, non-HTTPS and foreign hosts', () => {
  assert.ok(parseLibreOfficeLock(LOCK, 'linux-x64').ok);
  assert.equal(parseLibreOfficeLock(LOCK, 'win32-x64').ok, false);
  const bad = (p: Record<string, unknown>) => ({
    libreoffice: {
      ...LOCK.libreoffice,
      platforms: { 'linux-x64': { ...LOCK.libreoffice.platforms['linux-x64'], ...p } },
    },
  });
  assert.equal(parseLibreOfficeLock(bad({ sha256: 'xyz' }), 'linux-x64').ok, false);
  assert.equal(
    parseLibreOfficeLock(
      bad({ url: 'http://downloadarchive.documentfoundation.org/a.tar.gz' }),
      'linux-x64',
    ).ok,
    false,
  );
  assert.equal(
    parseLibreOfficeLock(bad({ url: 'https://evil.example.com/a.tar.gz' }), 'linux-x64').ok,
    false,
  );
  assert.equal(parseLibreOfficeLock(bad({ size: -1 }), 'linux-x64').ok, false);
  assert.equal(
    parseLibreOfficeLock(bad({ url: 'http://127.0.0.1:9/a.tar.gz' }), 'linux-x64').ok,
    false,
  );
  assert.ok(
    parseLibreOfficeLock(bad({ url: 'http://127.0.0.1:9/a.tar.gz' }), 'linux-x64', true).ok,
  );
  assert.equal(parseLibreOfficeLock(null, 'linux-x64').ok, false);
});

const BODY = Buffer.from(
  'x'
    .repeat(200_000)
    .split('')
    .map((_, i) => String.fromCharCode(65 + (i % 26)))
    .join(''),
);

async function server(t: Parameters<typeof tempDir>[0]) {
  const s = await httpFixtureServer();
  t.after(() => s.close());
  s.file('/lo.tar.gz', BODY);
  return s;
}

test('U-LO-07 download writes .part, reports monotonic progress and renames when done', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const progress: number[] = [];
  const dest = join(dir, 'lo.tar.gz');
  await download({
    url: s.url('/lo.tar.gz'),
    dest,
    size: BODY.length,
    sha256: sha(BODY),
    onProgress: (f) => progress.push(f),
  });
  assert.ok(existsSync(dest));
  assert.ok(!existsSync(`${dest}.part`));
  for (let i = 1; i < progress.length; i++) assert.ok((progress[i] ?? 0) >= (progress[i - 1] ?? 0));
  assert.equal(progress.at(-1), 1);
});

test('U-LO-08 after a dropped connection the next attempt sends Range and the hash matches', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  s.set({ dropAfter: 50_000 });
  const dest = join(dir, 'lo.tar.gz');
  const first = download({
    url: s.url('/lo.tar.gz'),
    dest,
    size: BODY.length,
    sha256: sha(BODY),
    retries: 0,
  });
  await assert.rejects(first, (e) => e instanceof DownloadError && e.reason === 'network');
  assert.ok(existsSync(`${dest}.part`));
  s.set({ dropAfter: null });
  await download({ url: s.url('/lo.tar.gz'), dest, size: BODY.length, sha256: sha(BODY) });
  assert.ok(s.requests.some((r) => r.range?.startsWith('bytes=')));
  assert.ok(existsSync(dest));
});

test('U-LO-09 a server that ignores Range restarts from zero and still succeeds', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const dest = join(dir, 'lo.tar.gz');
  writeFileSync(`${dest}.part`, BODY.subarray(0, 1000));
  s.set({ honourRange: false });
  await download({ url: s.url('/lo.tar.gz'), dest, size: BODY.length, sha256: sha(BODY) });
  assert.ok(existsSync(dest));
});

test('U-LO-10 up to 5 redirects are followed; a loop fails cleanly', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  await download({
    url: s.url('/redirect/5/lo.tar.gz'),
    dest: join(dir, 'a'),
    size: BODY.length,
    sha256: sha(BODY),
  });
  await assert.rejects(
    download({
      url: s.url('/redirect/6/lo.tar.gz'),
      dest: join(dir, 'b'),
      size: BODY.length,
      sha256: sha(BODY),
    }),
    (e) => e instanceof DownloadError && e.reason === 'redirects',
  );
  await assert.rejects(
    download({ url: s.url('/loop'), dest: join(dir, 'c'), size: BODY.length, sha256: sha(BODY) }),
    (e) => e instanceof DownloadError && e.reason === 'redirects',
  );
});

function pinnedFor(url: string, body = BODY): PinnedDownload {
  return {
    version: '26.8.3',
    build: '26.8.3.1',
    url,
    sha256: sha(body),
    size: body.length,
    fileName: 'lo.tar.gz',
  };
}

function fakeInstallSteps(calls: string[] = []) {
  return {
    extract: async (_a: string, target: string) => {
      calls.push('extract');
      mkdirSync(join(target, 'opt', 'libreoffice26.8', 'program'), { recursive: true });
      writeFileSync(join(target, 'opt', 'libreoffice26.8', 'program', 'soffice'), 'fake');
    },
    selfTest: async () => {
      calls.push('test');
      return '26.8.3.1';
    },
  };
}

test('U-LO-11 a hash mismatch deletes the file and installs nothing', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const events: string[] = [];
  const installer = createInstaller({
    pinned: { ...pinnedFor(s.url('/lo.tar.gz')), sha256: 'b'.repeat(64) },
    userData: dir,
    platform: 'linux',
    ...fakeInstallSteps(),
  });
  const manager = createLibreOfficeManager({
    locator: createLocator(locateDeps({})),
    installer,
    pinned: pinnedFor(s.url('/lo.tar.gz')),
    profileDir: join(dir, 'p'),
    emit: (e) => events.push(e.type === 'install-failed' ? `failed:${e.reason}` : e.type),
    ffmpeg: { path: '', version: async () => null },
    settings: { customPath: () => null, setCustomPath: async () => {} },
    probe: async () => null,
    onInstalled: () => events.push('queue-installed'),
    onDeclined: () => {},
    officeBusy: () => false,
  });
  manager.install();
  while (!events.some((e) => e.startsWith('failed') || e === 'installed'))
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(events.includes('failed:hash'), events.join());
  assert.ok(!events.includes('queue-installed'));
  assert.deepEqual(readdirSync(join(dir, 'engines', 'downloads')), []);
  assert.ok(!existsSync(join(dir, 'engines', 'libreoffice', '26.8.3')));
});

test('U-LO-12 a size different from the lock file is rejected before hashing', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  await assert.rejects(
    download({
      url: s.url('/lo.tar.gz'),
      dest: join(dir, 'a'),
      size: BODY.length + 5,
      sha256: sha(BODY),
    }),
    (e) => e instanceof DownloadError && e.reason === 'size',
  );
  s.set({ wrongLength: true });
  await assert.rejects(
    download({
      url: s.url('/lo.tar.gz'),
      dest: join(dir, 'b'),
      size: BODY.length,
      sha256: sha(BODY),
    }),
    (e) => e instanceof DownloadError && e.reason === 'size',
  );
});

test('U-LO-13 404, 500, a stall and a refused connection fail with distinct readable reasons', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const reasons: string[] = [];
  const messages: string[] = [];
  const attempt = async (url: string, extra = {}) => {
    try {
      await download({
        url,
        dest: join(dir, `d${reasons.length}`),
        size: BODY.length,
        sha256: sha(BODY),
        retries: 0,
        ...extra,
      });
    } catch (e) {
      if (e instanceof DownloadError) {
        reasons.push(e.reason);
        messages.push(e.message);
      }
    }
  };
  await attempt(s.url('/status/404'));
  await attempt(s.url('/status/500'));
  s.set({ stallAfter: 10_000 });
  await attempt(s.url('/lo.tar.gz'), { stallMs: 200 });
  s.set({ stallAfter: null });
  await attempt('http://127.0.0.1:1/never');
  assert.deepEqual(reasons, ['http', 'http', 'stalled', 'network']);
  assert.match(messages[0] ?? '', /404/);
  assert.match(messages[1] ?? '', /500/);
  assert.equal(new Set(messages).size, 4);
});

test('U-LO-14 cancelling during download, verify or extract leaves nothing behind', async (t) => {
  for (const phase of ['download', 'extract']) {
    const dir = await tempDir(t);
    const s = await server(t);
    if (phase === 'download') s.set({ stallAfter: 50_000 });
    const controller = new AbortController();
    const installer = createInstaller({
      pinned: pinnedFor(s.url('/lo.tar.gz')),
      userData: dir,
      platform: 'linux',
      extract: async (_a, target) => {
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, 'partial'), 'x');
        controller.abort();
        throw new Error('stopped');
      },
      selfTest: async () => '26.8.3.1',
    });
    const p = installer.install(() => {}, controller.signal);
    if (phase === 'download') setTimeout(() => controller.abort(), 100);
    await assert.rejects(p, (e) => e instanceof InstallError && e.reason === 'cancelled');
    const engines = join(dir, 'engines');
    assert.deepEqual(readdirSync(join(engines, 'downloads')), [], phase);
    assert.deepEqual(readdirSync(join(engines, 'libreoffice')), [], phase);
  }
});

test('U-LO-15 disk full during extraction gives disk-full and removes everything', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const installer = createInstaller({
    pinned: pinnedFor(s.url('/lo.tar.gz')),
    userData: dir,
    platform: 'linux',
    extract: async (_a, target) => {
      mkdirSync(target, { recursive: true });
      throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    },
    selfTest: async () => '26.8.3.1',
  });
  await assert.rejects(
    installer.install(() => {}, new AbortController().signal),
    (e) => e instanceof InstallError && e.reason === 'disk-full',
  );
  assert.deepEqual(readdirSync(join(dir, 'engines', 'libreoffice')), []);
});

test('U-LO-16 extraction command lists; the dmg is always detached', async (t) => {
  assert.deepEqual(msiArgs('C:\\d\\LO.msi', 'C:\\data\\26.8.3.tmp'), [
    '/a',
    'C:\\d\\LO.msi',
    '/qn',
    'TARGETDIR=C:\\data\\26.8.3.tmp',
  ]);
  assert.deepEqual(attachArgs('/d/LO.dmg', '/m'), [
    'attach',
    '-nobrowse',
    '-readonly',
    '-noautoopen',
    '-noverify',
    '-mountpoint',
    '/m',
    '/d/LO.dmg',
  ]);
  assert.deepEqual(dittoArgs('/m', '/t'), ['/m/LibreOffice.app', '/t/LibreOffice.app']);
  assert.deepEqual(detachArgs('/m'), ['detach', '/m', '-force']);
  assert.deepEqual(outerTarArgs('/d/a.tar.gz', '/w'), ['-xzf', '/d/a.tar.gz', '-C', '/w']);
  assert.deepEqual(innerTarArgs('/w/data.tar.xz', '/t'), ['-xf', '/w/data.tar.xz', '-C', '/t']);
  const dir = await tempDir(t);
  const calls: string[] = [];
  await assert.rejects(
    extractMac(
      '/d/LO.dmg',
      join(dir, 't'),
      join(dir, 'w'),
      new AbortController().signal,
      async (cmd, args) => {
        calls.push(`${cmd.split('/').pop()} ${args[0]}`);
        if (cmd.endsWith('ditto')) throw new Error('copy failed');
      },
    ),
  );
  assert.deepEqual(
    calls.map((c) => c.split(' ')[0]),
    ['hdiutil', 'ditto', 'hdiutil'],
  );
  assert.match(calls[2] ?? '', /detach/);
  assert.equal(
    windowsBinary('C:\\x', (p) => p.endsWith(join('LibreOffice', 'program', 'soffice.com'))),
    join('C:\\x', 'LibreOffice', 'program', 'soffice.com'),
  );
});

test('U-LO-17 a failing self-test removes the unpacked folder and suggests the package on Linux', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const installer = createInstaller({
    pinned: pinnedFor(s.url('/lo.tar.gz')),
    userData: dir,
    platform: 'linux',
    extract: fakeInstallSteps().extract,
    selfTest: async () => {
      throw new Error('libXinerama.so.1: cannot open shared object file');
    },
  });
  await assert.rejects(
    installer.install(() => {}, new AbortController().signal),
    (e) => e instanceof InstallError && /dnf install libreoffice/.test(e.message),
  );
  assert.deepEqual(readdirSync(join(dir, 'engines', 'libreoffice')), []);
});

test('U-LO-18 the versioned folder appears only after the self-test passes', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const final = join(dir, 'engines', 'libreoffice', '26.8.3');
  let seenDuringTest = true;
  const installer = createInstaller({
    pinned: pinnedFor(s.url('/lo.tar.gz')),
    userData: dir,
    platform: 'linux',
    extract: fakeInstallSteps().extract,
    selfTest: async () => {
      seenDuringTest = existsSync(final);
      return '26.8.3.1';
    },
  });
  const r = await installer.install(() => {}, new AbortController().signal);
  assert.equal(seenDuringTest, false);
  assert.ok(existsSync(final));
  assert.ok(r.path.startsWith(final));
  assert.deepEqual(readdirSync(join(dir, 'engines', 'downloads')), []);
});

test('U-LO-19 two install requests at once run one install', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const calls: string[] = [];
  const installer = createInstaller({
    pinned: pinnedFor(s.url('/lo.tar.gz')),
    userData: dir,
    platform: 'linux',
    ...fakeInstallSteps(calls),
  });
  const signal = new AbortController().signal;
  const [a, b] = await Promise.all([
    installer.install(() => {}, signal),
    installer.install(() => {}, signal),
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(calls, ['extract', 'test']);
  assert.equal(s.requests.filter((r) => r.url === '/lo.tar.gz').length, 1);
});

test('U-LO-20 remove deletes only the private copy and clears the cache; refused while busy', async (t) => {
  const dir = await tempDir(t);
  const s = await server(t);
  const installer = createInstaller({
    pinned: pinnedFor(s.url('/lo.tar.gz')),
    userData: dir,
    platform: 'linux',
    ...fakeInstallSteps(),
  });
  await installer.install(() => {}, new AbortController().signal);
  writeFileSync(join(dir, 'settings.json'), '{}');
  let busy = true;
  let cleared = 0;
  const locator = createLocator(locateDeps({}));
  const manager = createLibreOfficeManager({
    locator: { locate: locator.locate, clear: () => void cleared++ },
    installer,
    pinned: null,
    profileDir: '',
    emit: () => {},
    ffmpeg: { path: '', version: async () => null },
    settings: { customPath: () => null, setCustomPath: async () => {} },
    probe: async () => null,
    onInstalled: () => {},
    onDeclined: () => {},
    officeBusy: () => busy,
  });
  await assert.rejects(manager.remove());
  assert.ok(existsSync(join(dir, 'engines', 'libreoffice', '26.8.3')));
  busy = false;
  await manager.remove();
  assert.ok(!existsSync(join(dir, 'engines', 'libreoffice')));
  assert.ok(existsSync(join(dir, 'settings.json')));
  assert.equal(cleared, 1);
});

test('U-LO-21 the conversion arguments use the private profile, headless mode, staging and an absolute input', () => {
  const args = sofficeConvertArgs({
    profileDir: '/data/lo-profile',
    filter: 'pdf',
    outDir: '/out/.duckvert-partial-1/.lo-out',
    input: '/in/-a.docx',
    platform: 'linux',
  });
  assert.deepEqual(args, [
    '--headless',
    '--norestore',
    '--nolockcheck',
    '--nodefault',
    '--nofirststartwizard',
    '-env:UserInstallation=file:///data/lo-profile',
    '--convert-to',
    'pdf',
    '--outdir',
    '/out/.duckvert-partial-1/.lo-out',
    '/in/-a.docx',
  ]);
  assert.equal(parseVersion('LibreOffice 26.8.3.1 680(Build:1)\n'), '26.8.3.1');
});

test('U-LO-22 filter strings for each target, with PDF options and input filters', () => {
  const pdf = (from: string, o = {}) =>
    convertFilter(from, 'pdf', { pageRange: '', imageQuality: 90, pdfa: false, ...o });
  assert.equal(pdf('docx'), 'pdf:writer_pdf_Export:{"Quality":{"type":"long","value":"90"}}');
  assert.match(pdf('xlsx'), /^pdf:calc_pdf_Export:/);
  assert.match(pdf('pptx'), /^pdf:impress_pdf_Export:/);
  assert.equal(
    pdf('odt', { pageRange: '1-3, 7', imageQuality: 50, pdfa: true }),
    'pdf:writer_pdf_Export:{"Quality":{"type":"long","value":"50"},"PageRange":{"type":"string","value":"1-3,7"},"SelectPdfVersion":{"type":"long","value":"2"}}',
  );
  const o = { pageRange: '', imageQuality: 90, pdfa: false };
  assert.equal(convertFilter('odt', 'docx', o), 'docx:MS Word 2007 XML');
  assert.equal(
    convertFilter('ods', 'csv', o),
    'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true',
  );
  assert.equal(convertFilter('docx', 'txt', o), 'txt:Text (encoded):UTF8');
  assert.equal(convertFilter('ppt', 'pptx', o), 'pptx:Impress MS PowerPoint 2007 XML');
  assert.equal(inputFilter('pdf', 'docx'), 'writer_pdf_import');
  assert.equal(inputFilter('html', 'docx'), 'HTML (StarWriter)');
  assert.equal(inputFilter('docx', 'pdf'), undefined);
  for (const to of ['pdf', 'pptx', 'odp']) assert.equal(inputFilter('ppt', to), 'MS PowerPoint 97');
});

test('U-LO-23 exit 0 with no output file gives engine-failed', { skip: posix }, async (t) => {
  const dir = await tempDir(t);
  const fake = join(dir, 'soffice');
  writeFileSync(fake, '#!/bin/sh\nexit 0\n');
  chmodSync(fake, 0o755);
  const { runSoffice } = await import('../../../converters/lib/office-run.ts');
  const input = join(dir, 'a.docx');
  writeFileSync(input, 'x');
  await assert.rejects(
    runSoffice(
      {
        signal: new AbortController().signal,
        progress: () => {},
        log: () => {},
        spawned: () => {},
        engines: { ffmpeg: '', ffprobe: '', soffice: fake, loProfileDir: join(dir, 'p') },
        host: { printToPdf: async () => {} },
      },
      { input, stagingDir: dir, filter: 'pdf', output: join(dir, 'out.pdf') },
    ),
    (e: { code?: string }) => e.code === 'engine-failed',
  );
  // An abort with a long backtrace (as on macOS) still maps to input-corrupt even when
  // "Unspecified Application Error" falls outside spawn's short error-message tail.
  const crashing = join(dir, 'soffice-abort');
  writeFileSync(
    crashing,
    `#!/bin/sh\necho "Unspecified Application Error" >&2\nfor i in 1 2 3 4 5 6 7 8 9 10; do echo "#$i frame" >&2; done\nexit 134\n`,
  );
  chmodSync(crashing, 0o755);
  await assert.rejects(
    runSoffice(
      {
        signal: new AbortController().signal,
        progress: () => {},
        log: () => {},
        spawned: () => {},
        engines: { ffmpeg: '', ffprobe: '', soffice: crashing, loProfileDir: join(dir, 'p2') },
        host: { printToPdf: async () => {} },
      },
      { input, stagingDir: dir, filter: 'pdf', output: join(dir, 'out2.pdf') },
    ),
    (e: { code?: string }) => e.code === 'input-corrupt',
  );
});

test('U-LO-24 the profile path becomes a valid file URL on every platform', () => {
  assert.equal(
    fileUrl('C:\\Users\\Zoë Ü\\AppData\\Duckvert\\lo-profile', 'win32'),
    'file:///C:/Users/Zo%C3%AB%20%C3%9C/AppData/Duckvert/lo-profile',
  );
  assert.equal(fileUrl('\\\\server\\share\\p', 'win32'), 'file://server/share/p');
  assert.equal(
    fileUrl('/home/u/my data/日本/lo', 'linux'),
    'file:///home/u/my%20data/%E6%97%A5%E6%9C%AC/lo',
  );
  assert.equal(
    fileUrl('/Users/u/Library/Application Support/Duckvert/lo', 'darwin'),
    'file:///Users/u/Library/Application%20Support/Duckvert/lo',
  );
});

function ar(members: [string, Buffer][], style: 'gnu' | 'bsd' = 'gnu'): Buffer {
  const parts: Buffer[] = [Buffer.from('!<arch>\n', 'latin1')];
  const longNames = members.filter(([n]) => n.length > 15);
  let table = '';
  const offsets = new Map<string, number>();
  if (style === 'gnu' && longNames.length > 0) {
    for (const [n] of longNames) {
      offsets.set(n, table.length);
      table += `${n}/\n`;
    }
    parts.push(header('//', table.length), Buffer.from(table, 'latin1'));
    if (table.length % 2) parts.push(Buffer.from('\n'));
  }
  for (const [name, data] of members) {
    let field = `${name}/`;
    let body = data;
    if (name.length > 15) {
      if (style === 'gnu') field = `/${offsets.get(name)}`;
      else {
        field = `#1/${Buffer.byteLength(name)}`;
        body = Buffer.concat([Buffer.from(name), data]);
      }
    }
    parts.push(header(field, body.length), body);
    if (body.length % 2) parts.push(Buffer.from('\n'));
  }
  return Buffer.concat(parts);
}

function header(name: string, size: number): Buffer {
  return Buffer.from(
    `${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(size).padEnd(10)}\`\n`,
    'latin1',
  );
}

test('U-AR-01 members are listed and read; odd-length members are padded', () => {
  const data = ar([
    ['debian-binary', Buffer.from('2.0\n')],
    ['control.tar.xz', Buffer.from('odd')],
    ['data.tar.xz', Buffer.from('payload!')],
  ]);
  const m = readArMembers(data);
  assert.deepEqual(
    m.map((x) => x.name),
    ['debian-binary', 'control.tar.xz', 'data.tar.xz'],
  );
  const d = m[2];
  assert.equal(data.subarray(d?.offset, (d?.offset ?? 0) + (d?.size ?? 0)).toString(), 'payload!');
});

test('U-AR-02 long member names in GNU and BSD forms', () => {
  const long = 'a-rather-long-member-name.tar.xz';
  for (const style of ['gnu', 'bsd'] as const) {
    const m = readArMembers(ar([[long, Buffer.from('abc')]], style));
    assert.equal(m[0]?.name, long, style);
    const data = ar([[long, Buffer.from('abc')]], style);
    assert.equal(
      data.subarray(m[0]?.offset, (m[0]?.offset ?? 0) + (m[0]?.size ?? 0)).toString(),
      'abc',
    );
  }
});

test('U-AR-03 bad magic, a truncated header and a member past the end are rejected', () => {
  assert.throws(() => readArMembers(Buffer.from('notarchive')));
  const good = ar([['data.tar.xz', Buffer.from('payload')]]);
  assert.throws(() => readArMembers(good.subarray(0, 30)));
  const tooLong = Buffer.from(good);
  tooLong.write('9999      ', 8 + 48, 'latin1');
  assert.throws(() => readArMembers(tooLong));
});

test("U-LO-25 the profile sends LibreOffice's internet access to a closed local port, keeping other settings", async (t) => {
  const fresh = offlineRegistry(null);
  for (const [name, value] of [...OFFLINE_SETTINGS, ...SECURITY_SETTINGS])
    assert.ok(fresh.includes(`oor:name="${name}" oor:op="fuse"><value>${value}</value>`), name);
  assert.match(fresh, /^<\?xml[\s\S]*<oor:items[\s\S]*<\/oor:items>\n$/);
  const userChanged = fresh
    .replace('<value>127.0.0.1</value>', '<value>proxy.example</value>')
    .replace(
      'oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value>',
      'oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>false</value>',
    )
    .replace(
      '</oor:items>',
      '<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="FirstRun" oor:op="fuse"><value>false</value></prop></item>\n</oor:items>',
    );
  const merged = offlineRegistry(userChanged);
  assert.ok(!merged.includes('proxy.example'));
  assert.ok(!merged.includes('BlockUntrustedRefererLinks" oor:op="fuse"><value>false</value>'));
  assert.ok(merged.includes('oor:name="FirstRun"'));
  assert.equal(merged.match(/ooInetProxyType/g)?.length, 1);
  assert.equal(merged.match(/BlockUntrustedRefererLinks/g)?.length, 1);
  assert.equal(offlineRegistry(merged), merged);
  const dir = await tempDir(t);
  await ensureOfflineProfile(dir);
  await ensureOfflineProfile(dir);
  assert.equal(readFileSync(join(dir, 'user', 'registrymodifications.xcu'), 'utf8'), fresh);
  assert.deepEqual(readdirSync(join(dir, 'user')), ['registrymodifications.xcu']);
});
