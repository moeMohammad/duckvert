// Writes out/licenses.txt: every package shipped inside the app and every engine, with its
// licence text. Run after `electron-vite build` (npm run build does), so the file lands in
// out/ and is packed with the app. The About section of Settings shows it.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LICENCE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i;

export function packageDir(name, from) {
  let dir = from;
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function licenceText(dir) {
  const files = readdirSync(dir)
    .filter((f) => LICENCE_FILE.test(f))
    .sort();
  return files.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join('\n\n');
}

/** Packages reachable from package.json's dependencies (and installed optional ones). */
export function shippedPackages(root = ROOT, extra = []) {
  const out = new Map();
  const visit = (name, from) => {
    const dir = packageDir(name, from);
    if (!dir) return;
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const key = `${pkg.name}@${pkg.version}`;
    if (out.has(key)) return;
    const licence =
      typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? 'UNKNOWN');
    out.set(key, { name: pkg.name, version: pkg.version, licence, text: licenceText(dir) });
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }))
      visit(dep, dir);
  };
  const top = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const dep of [...Object.keys(top.dependencies ?? {}), ...extra]) visit(dep, root);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function engineEntries(root = ROOT, platformKey = `${process.platform}-${process.arch}`) {
  const lock = JSON.parse(readFileSync(join(root, 'engines.lock.json'), 'utf8'));
  const ff = lock.ffmpeg?.platforms?.[platformKey];
  const ffSource = (lock.ffmpeg?.sources ?? []).find((s) => s.version === ff?.version);
  // BtbN (Linux/Windows) bundles LICENSE.txt; Martin Riedl (macOS) ships only the binaries,
  // under the same GPL-3.0-or-later licence as the repository's LICENSE file.
  const ffLicence = [
    join(root, 'resources', 'bin', platformKey, 'LICENSE.txt'),
    join(root, 'LICENSE'),
  ].find((p) => existsSync(p));
  const electronDir = packageDir('electron', root);
  const electronVersion = electronDir
    ? JSON.parse(readFileSync(join(electronDir, 'package.json'), 'utf8')).version
    : 'unknown';
  return [
    {
      name: 'FFmpeg',
      version: ff?.version ?? 'unknown',
      licence: 'GPL-3.0-or-later (this build includes GPL components such as x264 and x265)',
      text: [
        `Binary from ${ff?.files?.[0]?.url ?? 'unknown'}.`,
        `Corresponding source: ${ffSource?.url ?? 'https://ffmpeg.org/download.html'}`,
        'Also attached beside the installers on each GitHub Release (GPL-3.0 section 6).',
        'Duckvert runs ffmpeg and ffprobe as separate programs.',
        '',
        ffLicence ? readFileSync(ffLicence, 'utf8').trim() : '(licence file not found)',
      ].join('\n'),
    },
    {
      name: 'Electron and Chromium',
      version: electronVersion,
      licence: 'MIT (Electron); Chromium components under their own licences',
      text: 'See LICENSE.electron.txt and LICENSES.chromium.html in the application folder.',
    },
    {
      name: 'LibreOffice',
      version: lock.libreoffice?.version ?? 'see engines.lock.json',
      licence: 'MPL-2.0',
      text: 'Not shipped with Duckvert. Downloaded from libreoffice.org on request, or an existing installation is used.',
    },
  ];
}

export function renderLicences(packages, engines, version) {
  const lines = [
    `Duckvert ${version}`,
    '',
    'Duckvert is free software under the GNU General Public License, version 3 or later',
    '(GPL-3.0-or-later), the same licence as the ffmpeg build it ships. The full text is the',
    "FFmpeg entry's licence below.",
    '',
    'Third-party software',
    '====================',
    '',
    'Engines',
    '=======',
  ];
  const block = (e) => {
    lines.push(
      '',
      `${e.name} ${e.version}`,
      `Licence: ${e.licence}`,
      '',
      e.text || '(no licence file in the package)',
      '',
      '-'.repeat(72),
    );
  };
  for (const e of engines) block(e);
  lines.push('', 'Packages', '========');
  for (const p of packages) block(p);
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  // On Linux the app ships sharp's WebAssembly build beside the archive (electron-builder.yml).
  const extra = process.platform === 'linux' ? ['@img/sharp-wasm32'] : [];
  const packages = shippedPackages(ROOT, extra);
  const text = renderLicences(packages, engineEntries(), version);
  mkdirSync(join(ROOT, 'out'), { recursive: true });
  writeFileSync(join(ROOT, 'out', 'licenses.txt'), text);
  console.log(`licenses: ${packages.length} packages and 3 engines written to out/licenses.txt`);
}
