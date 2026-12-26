import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { REPO_ROOT } from '../../../tests/helpers/paths.ts';
import {
  compareVersions,
  type InstallKind,
  parseChecksums,
  parseVersion,
  releaseAssetName,
  type UpdateStatus,
} from '../../shared/update.ts';
import { applyUpdate, detectInstall, downloadTarget, nsisArgs } from './platform-update.ts';
import { parseRelease, UPDATE_PUBLIC_KEY, verifyChecksums } from './release.ts';
import {
  CHECK_EVERY_MS,
  createUpdater,
  type DownloadRequest,
  FIRST_CHECK_MS,
  UpdateRefusal,
  type UpdaterDeps,
} from './updater.ts';

function testKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const signText = (text: string) =>
    sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64');
  return { pub, signText };
}

test('U-UPD-01 versions order by semantic versioning, pre-releases before their release', () => {
  const ordered = ['0.1.0-rc.1', '0.1.0-rc.2', '0.1.0-rc.10', '0.1.0', '0.1.1', '0.2.0', '1.0.0'];
  for (let i = 0; i < ordered.length - 1; i++) {
    const a = ordered[i] ?? '';
    const b = ordered[i + 1] ?? '';
    assert.ok(compareVersions(a, b) < 0, `${a} < ${b}`);
    assert.ok(compareVersions(b, a) > 0, `${b} > ${a}`);
  }
  assert.equal(compareVersions('v1.2.3', '1.2.3'), 0);
  assert.ok(compareVersions('1.0.0-alpha', '1.0.0-alpha.1') < 0);
  assert.ok(compareVersions('1.0.0-1', '1.0.0-alpha') < 0, 'numeric identifiers sort first');
  assert.equal(parseVersion('1.2'), null);
  assert.equal(parseVersion('latest'), null);
  assert.throws(() => compareVersions('x', '1.0.0'));
});

test('U-UPD-02 release file names match electron-builder, and the checksum list parses', () => {
  const config = parse(readFileSync(join(REPO_ROOT, 'electron-builder.yml'), 'utf8')) as {
    nsis: { artifactName: string };
    appImage: { artifactName: string };
    dmg: { artifactName: string };
  };
  const expand = (pattern: string, arch: string, ext: string) => {
    const vars: Record<string, string> = { productName: 'Duckvert', version: '1.2.3', arch, ext };
    return pattern.replace(/\$\{(\w+)\}/g, (m, key: string) => vars[key] ?? m);
  };
  assert.equal(releaseAssetName('v1.2.3', 'nsis'), expand(config.nsis.artifactName, 'x64', 'exe'));
  assert.equal(
    releaseAssetName('1.2.3', 'appimage'),
    expand(config.appImage.artifactName, 'x86_64', 'AppImage'),
  );
  assert.equal(
    releaseAssetName('1.2.3', 'mac-bundle'),
    expand(config.dmg.artifactName, 'arm64', 'dmg'),
  );
  const a = 'a'.repeat(64);
  const b = 'B'.repeat(64);
  const sums = parseChecksums(
    `${a}  Duckvert-1.2.3-x64.exe\n${b} *Duckvert-1.2.3-arm64.dmg\r\njunk\n`,
  );
  assert.equal(sums.get('Duckvert-1.2.3-x64.exe'), a);
  assert.equal(sums.get('Duckvert-1.2.3-arm64.dmg'), b.toLowerCase());
  assert.equal(sums.size, 2);
});

test('U-UPD-03 only the release key signature over the exact checksum list is accepted', () => {
  const k = testKey();
  const text = `${'c'.repeat(64)}  Duckvert-1.2.3-x64.exe\n`;
  const sig = k.signText(text);
  assert.equal(verifyChecksums(text, sig, k.pub), true);
  assert.equal(verifyChecksums(`${text} `, sig, k.pub), false, 'tampered list');
  assert.equal(verifyChecksums(text, sig, testKey().pub), false, 'another key');
  assert.equal(verifyChecksums(text, 'not base64 at all', k.pub), false);
  assert.equal(verifyChecksums(text, sig, 'bm90IGEga2V5'), false, 'not a key');
  // The embedded key is a valid Ed25519 public key (and so not the test key).
  assert.equal(verifyChecksums(text, sig, UPDATE_PUBLIC_KEY), false);
  assert.equal(Buffer.from(UPDATE_PUBLIC_KEY, 'base64').length, 44);
});

test('U-UPD-04 the release JSON: drafts and pre-releases are ignored, bad assets dropped', () => {
  const base = {
    tag_name: 'v1.2.3',
    html_url: 'https://github.com/moeMohammad/duckvert/releases/tag/v1.2.3',
    assets: [
      { name: 'ok.exe', browser_download_url: 'https://example.test/ok.exe', size: 10 },
      { name: 'http.exe', browser_download_url: 'http://example.test/x', size: 10 },
      { name: 'nosize.exe', browser_download_url: 'https://example.test/y' },
      'junk',
    ],
  };
  const r = parseRelease(base);
  assert.equal(r?.version, '1.2.3');
  assert.deepEqual(
    r?.assets.map((a) => a.name),
    ['ok.exe'],
  );
  assert.deepEqual(
    parseRelease(base, true)?.assets.map((a) => a.name),
    ['ok.exe', 'http.exe'],
  );
  assert.equal(parseRelease({ ...base, draft: true }), null);
  assert.equal(parseRelease({ ...base, prerelease: true }), null);
  assert.equal(parseRelease({ ...base, tag_name: 'nightly' }), null);
  assert.equal(parseRelease(null), null);
});

test('U-UPD-05 install kind per platform; anything else gets a reason and the release page', () => {
  const base = {
    isPackaged: true,
    env: {},
    exists: () => false,
    writable: () => true,
  };
  const win = (exists: boolean) =>
    detectInstall({
      ...base,
      platform: 'win32',
      execPath: 'C:\\Users\\u\\AppData\\Local\\Programs\\duckvert\\Duckvert.exe',
      exists: (p) =>
        exists && p === 'C:\\Users\\u\\AppData\\Local\\Programs\\duckvert\\Uninstall Duckvert.exe',
    });
  assert.deepEqual(win(true), { kind: 'nsis' });
  assert.equal(win(false).kind, null);
  const mac = (execPath: string, writable = true) =>
    detectInstall({ ...base, platform: 'darwin', execPath, writable: () => writable });
  assert.deepEqual(mac('/Applications/Duckvert.app/Contents/MacOS/Duckvert'), {
    kind: 'mac-bundle',
  });
  assert.equal(mac('/Volumes/Duckvert/Duckvert.app/Contents/MacOS/Duckvert').kind, null);
  assert.equal(
    mac('/private/var/folders/x/AppTranslocation/y/d/Duckvert.app/Contents/MacOS/Duckvert').kind,
    null,
  );
  assert.equal(mac('/Applications/Duckvert.app/Contents/MacOS/Duckvert', false).kind, null);
  const linux = (env: Record<string, string>, writable = true) =>
    detectInstall({
      ...base,
      platform: 'linux',
      execPath: '/tmp/.mount_x/duckvert',
      env,
      writable: () => writable,
    });
  assert.deepEqual(linux({ APPIMAGE: '/home/u/Apps/Duckvert.AppImage' }), { kind: 'appimage' });
  assert.equal(linux({ APPIMAGE: '/opt/Duckvert.AppImage' }, false).kind, null);
  const pkg = linux({});
  assert.equal(pkg.kind, null);
  assert.match(pkg.kind === null ? pkg.detail : '', /package/);
  assert.equal(
    detectInstall({ ...base, isPackaged: false, platform: 'linux', execPath: '/x' }).kind,
    null,
  );
  assert.equal(
    downloadTarget('appimage', 'Duckvert-1.2.3-x86_64.AppImage', {
      updatesDir: '/u/updates',
      appImage: '/home/u/Apps/Duckvert.AppImage',
      join: (...p) => p.join('/'),
    }),
    '/home/u/Apps/.Duckvert-1.2.3-x86_64.AppImage',
  );
  assert.equal(
    downloadTarget('nsis', 'D.exe', {
      updatesDir: 'U',
      appImage: undefined,
      join: (...p) => p.join('/'),
    }),
    'U/D.exe',
  );
});

test('U-UPD-06 each install kind swaps itself in the documented order', async () => {
  const calls: string[] = [];
  const deps = (execPath: string, env: Record<string, string> = {}) => ({
    execPath,
    env,
    spawnDetached: async (c: string, a: string[]) => {
      calls.push(`spawn ${c} ${a.join(' ')}`);
    },
    extractMac: async (dmg: string, target: string, _work: string, app: string) => {
      calls.push(`extract ${dmg} ${target} ${app}`);
    },
    mkdtemp: async (prefix: string) => `${prefix}X`,
    rename: async (from: string, to: string) => {
      calls.push(`rename ${from} ${to}`);
    },
    chmod: async (p: string, m: number) => {
      calls.push(`chmod ${p} ${m.toString(8)}`);
    },
    relaunch: () => {
      calls.push('relaunch');
    },
    startOnQuit: (path: string) => {
      calls.push(`start on quit ${path}`);
    },
    quit: () => {
      calls.push('quit');
    },
  });
  await applyUpdate('nsis', 'C:\\u\\D.exe', deps('C:\\p\\Duckvert.exe'));
  assert.deepEqual(calls.splice(0), [`spawn C:\\u\\D.exe ${nsisArgs().join(' ')}`, 'quit']);
  assert.deepEqual(nsisArgs(), ['/S', '--updated', '--force-run']);

  await applyUpdate(
    'mac-bundle',
    '/u/D.dmg',
    deps('/Applications/My Duckvert.app/Contents/MacOS/Duckvert'),
  );
  assert.deepEqual(calls.splice(0), [
    'extract /u/D.dmg /Applications/.duckvert-update-X Duckvert.app',
    'rename /Applications/My Duckvert.app /Applications/.duckvert-update-X/old.app',
    'rename /Applications/.duckvert-update-X/Duckvert.app /Applications/My Duckvert.app',
    'relaunch',
    'quit',
  ]);

  const image = '/home/u/Apps/Duckvert.AppImage';
  await applyUpdate(
    'appimage',
    '/home/u/Apps/.new',
    deps('/tmp/.mount/duckvert', { APPIMAGE: image }),
  );
  assert.deepEqual(calls.splice(0), [
    'chmod /home/u/Apps/.new 755',
    `rename /home/u/Apps/.new ${image}`,
    `start on quit ${image}`,
    'quit',
  ]);
  await assert.rejects(applyUpdate('appimage', '/x', deps('/x')));
  assert.deepEqual(calls, [], 'nothing happens when the AppImage path is unknown');

  // The new bundle cannot be moved into place: the old one goes back, and nothing restarts.
  const failing = deps('/Applications/Duckvert.app/Contents/MacOS/Duckvert');
  await assert.rejects(
    applyUpdate('mac-bundle', '/u/D.dmg', {
      ...failing,
      rename: async (from, to) => {
        if (from.endsWith('/Duckvert.app') && from.includes('.duckvert-update-')) {
          throw new Error('EPERM');
        }
        await failing.rename(from, to);
      },
    }),
    /EPERM/,
  );
  assert.deepEqual(calls.splice(0), [
    'extract /u/D.dmg /Applications/.duckvert-update-X Duckvert.app',
    'rename /Applications/Duckvert.app /Applications/.duckvert-update-X/old.app',
    'rename /Applications/.duckvert-update-X/old.app /Applications/Duckvert.app',
  ]);
});

interface Harness {
  deps: UpdaterDeps;
  statuses: UpdateStatus[];
  downloads: DownloadRequest[];
  applied: [InstallKind, string][];
  timers: { fn: () => void; ms: number; cancelled: boolean }[];
  requests: string[];
}

function harness(o: {
  current?: string;
  latest?: string | null;
  kind?: InstallKind | null;
  signedBy?: 'release' | 'other';
  fail?: boolean;
  busy?: boolean;
}): Harness {
  const k = testKey();
  const other = testKey();
  const version = o.latest === undefined ? '1.1.0' : o.latest;
  const asset = version ? releaseAssetName(version, 'nsis') : '';
  const sums = `${'d'.repeat(64)}  ${asset}\n`;
  const sig = (o.signedBy === 'other' ? other : k).signText(sums);
  const requests: string[] = [];
  const respond = (body: unknown, status = 200) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    if (o.fail) throw new TypeError('fetch failed');
    if (url === 'https://api.test/latest') {
      if (version === null) return respond({ message: 'Not Found' }, 404);
      return respond({
        tag_name: `v${version}`,
        html_url: `https://github.com/moeMohammad/duckvert/releases/tag/v${version}`,
        assets: [
          { name: asset, browser_download_url: `https://dl.test/${asset}`, size: 1234 },
          { name: 'SHA256SUMS', browser_download_url: 'https://dl.test/SHA256SUMS', size: 1 },
          {
            name: 'SHA256SUMS.sig',
            browser_download_url: 'https://dl.test/SHA256SUMS.sig',
            size: 1,
          },
        ],
      });
    }
    if (url === 'https://dl.test/SHA256SUMS') return respond(sums);
    if (url === 'https://dl.test/SHA256SUMS.sig') return respond(sig);
    return respond('nope', 404);
  }) as typeof fetch;
  const h: Harness = {
    statuses: [],
    downloads: [],
    applied: [],
    timers: [],
    requests,
  } as unknown as Harness;
  h.deps = {
    current: o.current ?? '1.0.0',
    install:
      o.kind === null ? { kind: null, detail: 'packaged by hand' } : { kind: o.kind ?? 'nsis' },
    fetch: fakeFetch,
    apiUrl: 'https://api.test/latest',
    publicKey: k.pub,
    target: (_kind, name) => `/updates/${name}`,
    download: async (r) => {
      h.downloads.push(r);
      r.onProgress(0.5);
    },
    apply: async (kind, file) => {
      h.applied.push([kind, file]);
    },
    busy: () => o.busy ?? false,
    emit: (s) => h.statuses.push(s),
    log: () => {},
    now: () => 42,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      h.timers.push(t);
      return {
        cancel: () => {
          t.cancelled = true;
        },
      };
    },
  };
  return h;
}

test('U-UPD-07 a check reports up to date, an update, or a quiet error', async () => {
  const same = harness({ latest: '1.0.0' });
  assert.equal((await createUpdater(same.deps).check()).state, 'up-to-date');
  const none = harness({ latest: null });
  assert.equal((await createUpdater(none.deps).check()).state, 'up-to-date');
  const older = harness({ current: '1.2.0', latest: '1.1.0' });
  assert.equal((await createUpdater(older.deps).check()).state, 'up-to-date');

  const newer = harness({});
  const s = await createUpdater(newer.deps).check();
  assert.equal(s.state, 'available');
  assert.equal(s.latest, '1.1.0');
  assert.equal(s.canInstall, true);
  assert.equal(s.checkedAt, 42);
  assert.deepEqual(
    newer.statuses.map((x) => x.state),
    ['checking', 'available'],
  );

  const manual = await createUpdater(harness({ kind: null }).deps).check();
  assert.equal(manual.state, 'available');
  assert.equal(manual.canInstall, false);
  assert.equal(manual.detail, 'packaged by hand');

  const offline = await createUpdater(harness({ fail: true }).deps).check();
  assert.equal(offline.state, 'error');
  assert.match(offline.detail ?? '', /could not reach GitHub/);
});

test('U-UPD-08 install verifies the signed checksum, downloads with that hash, then applies', async () => {
  const h = harness({});
  const u = createUpdater(h.deps);
  await u.check();
  await u.install();
  assert.equal(h.downloads.length, 1);
  const d = h.downloads[0];
  assert.equal(d?.url, 'https://dl.test/Duckvert-1.1.0-x64.exe');
  assert.equal(d?.sha256, 'd'.repeat(64));
  assert.equal(d?.size, 1234);
  assert.equal(d?.dest, '/updates/Duckvert-1.1.0-x64.exe');
  assert.deepEqual(h.applied, [['nsis', '/updates/Duckvert-1.1.0-x64.exe']]);
  assert.deepEqual(h.statuses.map((x) => x.state).slice(-3), [
    'downloading',
    'downloading',
    'installing',
  ]);

  // A list signed by another key is refused before anything is downloaded.
  const forged = harness({ signedBy: 'other' });
  const f = createUpdater(forged.deps);
  await f.check();
  await assert.rejects(f.install(), /signature/);
  assert.equal(forged.downloads.length, 0);
  assert.equal(forged.applied.length, 0);
  assert.equal(f.status().state, 'error');

  // Never while conversions run, and never without an update this copy can install.
  const busy = harness({ busy: true });
  const b = createUpdater(busy.deps);
  await b.check();
  await assert.rejects(b.install(), UpdateRefusal);

  // Conversions that started during the download are not killed; the update stays on offer.
  const late = harness({});
  let running = false;
  const l = createUpdater({
    ...late.deps,
    busy: () => running,
    download: async () => {
      running = true;
    },
  });
  await l.check();
  await assert.rejects(l.install(), UpdateRefusal);
  assert.deepEqual(late.applied, []);
  assert.equal(l.status().state, 'available');
  assert.match(l.status().detail ?? '', /running conversions/);
  const manual = harness({ kind: null });
  const m = createUpdater(manual.deps);
  await m.check();
  await assert.rejects(m.install(), UpdateRefusal);
  await assert.rejects(createUpdater(harness({}).deps).install(), UpdateRefusal, 'no check yet');
});

test('U-UPD-09 automatic checks: first after start-up, then every few hours; off means none', async () => {
  const h = harness({ latest: '1.0.0' });
  const u = createUpdater(h.deps);
  u.schedule(false);
  assert.equal(h.timers.length, 0);
  assert.equal(h.requests.length, 0, 'no request at all while checks are off');
  u.schedule(true);
  assert.equal(h.timers[0]?.ms, FIRST_CHECK_MS);
  h.timers[0]?.fn();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.requests.length, 1);
  assert.equal(h.timers[1]?.ms, CHECK_EVERY_MS);
  u.schedule(false);
  assert.equal(h.timers[1]?.cancelled, true);
  // Two overlapping checks make one request.
  await Promise.all([u.check(), u.check()]);
  assert.equal(h.requests.length, 2);
});
