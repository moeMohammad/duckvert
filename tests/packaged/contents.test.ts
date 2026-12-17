// K-03, K-04, K-06, K-07, K-10: what the packaged app and installers contain.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  readableExtensions,
  readableMimeTypes,
} from '../../src/main/shell-integration/catalogue.ts';
import { listAsar, readAsarFile } from '../helpers/asar.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { findPackagedApp, NOT_BUILT } from './packaged-app.ts';

const app = findPackagedApp();
const PLATFORM_KEY = `${process.platform}-${process.arch}`;
const DIST = join(REPO_ROOT, 'dist');
const INSTALLERS = existsSync(DIST)
  ? readdirSync(DIST).filter((f) => /\.(AppImage|deb|rpm|exe|dmg)$/.test(f))
  : [];
const NO_INSTALLERS = 'no installers in dist/; run npm run dist';

test('K-03 the app archive holds no tests, fixtures, source maps or other platforms engine entries', {
  skip: app ? false : NOT_BUILT,
}, () => {
  if (!app) return;
  const entries = listAsar(join(app.resources, 'app.asar')).map((e) => e.path);
  assert.ok(entries.includes('out/main/index.js'));
  const bad = entries.filter(
    (p) =>
      /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) ||
      p.endsWith('.map') ||
      /(^|\/)(tests?|__tests__|fixtures)\//.test(p) ||
      p.startsWith('src/') ||
      p.startsWith('resources/bin/'),
  );
  assert.deepEqual(bad, []);
  // engines.lock.json is packed so the LibreOffice download can be verified; ffmpeg itself
  // is not downloaded by the app, so other platforms' ffmpeg entries are inert text.
  assert.ok(entries.includes('engines.lock.json'));
});

test('K-04 only this platform ffmpeg is bundled, and it is executable', {
  skip: app ? false : NOT_BUILT,
}, () => {
  if (!app) return;
  const root = join(app.resources, 'ffmpeg');
  const exe = process.platform === 'win32' ? '.exe' : '';
  for (const name of ['ffmpeg', 'ffprobe']) {
    const p = join(root, 'bin', `${name}${exe}`);
    assert.ok(existsSync(p), p);
    if (process.platform !== 'win32') accessSync(p, constants.X_OK);
    const r = spawnSync(p, ['-version'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  // Nothing for another platform: no Windows binaries on Linux and the other way round.
  const all = readdirSync(root, { recursive: true }).map(String);
  if (process.platform !== 'win32')
    assert.ok(!all.some((f) => f.endsWith('.exe') || f.endsWith('.dll')));
  if (process.platform === 'win32')
    assert.ok(!all.some((f) => f.endsWith('.so') || f.endsWith('.dylib')));
  assert.ok(!existsSync(join(app.resources, 'bin')), 'resources/bin is not copied whole');
  assert.ok(!all.includes('.lock-stamp'));
});

test('K-06 file associations reach the package metadata for every readable type', {
  skip:
    process.platform === 'linux'
      ? INSTALLERS.some((f) => f.endsWith('.AppImage'))
        ? false
        : NO_INSTALLERS
      : process.platform === 'darwin'
        ? app
          ? false
          : NOT_BUILT
        : 'Windows has no fileAssociations (must not take over defaults)',
}, () => {
  if (process.platform === 'darwin') {
    if (!app) return;
    const plist = join(app.dir, 'Contents', 'Info.plist');
    const r = spawnSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const parsed = JSON.parse(r.stdout) as {
      CFBundleDocumentTypes?: {
        CFBundleTypeExtensions?: string[];
        CFBundleTypeRole?: string;
        LSHandlerRank?: string;
      }[];
    };
    const types = parsed.CFBundleDocumentTypes ?? [];
    assert.ok(types.length >= 40, `${types.length} document types`);
    const exts = new Set<string>();
    for (const dt of types) {
      assert.equal(dt.CFBundleTypeRole, 'Viewer');
      assert.equal(dt.LSHandlerRank, 'Alternate');
      for (const e of dt.CFBundleTypeExtensions ?? []) exts.add(e.toLowerCase());
    }
    const expected = readableExtensions();
    for (const e of expected) assert.ok(exts.has(e), `missing extension ${e}`);
    assert.equal(exts.size, expected.length);
    return;
  }
  const appImage = INSTALLERS.find((f) => f.endsWith('.AppImage')) ?? '';
  const r = spawnSync(join(DIST, appImage), ['--appimage-extract', '*.desktop'], {
    cwd: join(DIST),
    encoding: 'utf8',
    env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const desktop = readdirSync(join(DIST, 'squashfs-root')).find((f) => f.endsWith('.desktop'));
  assert.ok(desktop);
  const text = readFileSync(join(DIST, 'squashfs-root', desktop), 'utf8');
  const mimes = new Set((/^MimeType=(.*)$/m.exec(text)?.[1] ?? '').split(';').filter(Boolean));
  const firstMimes = readableMimeTypes();
  // fileAssociations carry one MIME type per format (the catalogue's first).
  assert.ok(mimes.size >= 40, `${mimes.size} MIME types`);
  for (const m of mimes) assert.ok(firstMimes.includes(m), m);
  assert.ok(mimes.has('image/png') && mimes.has('video/mp4') && mimes.has('application/pdf'));
  // Listed as a handler only; Linux has no "default" flag here, the user's choice stays.
  assert.doesNotMatch(text, /^NoDisplay=true/m);
});

test('K-07 each installer is under 200 MB', {
  skip: INSTALLERS.length > 0 ? false : NO_INSTALLERS,
}, () => {
  for (const f of INSTALLERS) {
    const mb = statSync(join(DIST, f)).size / 1024 / 1024;
    assert.ok(mb < 200, `${f}: ${mb.toFixed(0)} MB`);
  }
});

test('K-10 the licences file lists every shipped package and engine', async () => {
  // A plain .mjs build script without type declarations.
  const script = '../../scripts/licenses.mjs';
  const { shippedPackages, engineEntries, renderLicences } = (await import(script)) as {
    shippedPackages(root?: string, extra?: string[]): { name: string; version: string }[];
    engineEntries(root?: string, key?: string): { name: string }[];
    renderLicences(p: unknown[], e: unknown[], v: string): string;
  };
  // Independent list: production packages in the lock file that are installed here.
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { dev?: boolean; devOptional?: boolean; optional?: boolean }>;
  };
  const wasm = ['@img/sharp-wasm32'];
  // sharp's WebAssembly build is installed everywhere but shipped only on Linux.
  const notShipped = new Set<string>();
  if (process.platform !== 'linux') {
    const withoutWasm = new Set(shippedPackages(REPO_ROOT).map((p) => p.name));
    for (const p of shippedPackages(REPO_ROOT, wasm))
      if (!withoutWasm.has(p.name)) notShipped.add(p.name);
  }
  const expected = new Set<string>();
  for (const [path, meta] of Object.entries(lock.packages)) {
    if (!path.startsWith('node_modules/') || meta.dev || meta.devOptional) continue;
    if (!existsSync(join(REPO_ROOT, path, 'package.json'))) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (!notShipped.has(name)) expected.add(name);
  }
  const listed = shippedPackages(REPO_ROOT, process.platform === 'linux' ? wasm : []);
  const names = new Set(listed.map((p) => p.name));
  for (const name of expected) assert.ok(names.has(name), `${name} is shipped but not listed`);
  const text = renderLicences(listed, engineEntries(REPO_ROOT, PLATFORM_KEY), '0');
  for (const engine of ['FFmpeg', 'Electron and Chromium', 'LibreOffice'])
    assert.ok(text.includes(engine), engine);
  assert.match(text, /GNU GENERAL PUBLIC LICENSE/, 'the ffmpeg licence text is included');
  if (app) {
    const packed = readAsarFile(join(app.resources, 'app.asar'), 'out/licenses.txt').toString();
    for (const name of names)
      assert.ok(packed.includes(`\n${name} `), `${name} missing from the packaged file`);
  }
});
