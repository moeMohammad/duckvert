// Fills version, URL, size and SHA-256 for the pinned LibreOffice build in engines.lock.json,
// from the ".mirrorlist" page The Document Foundation publishes beside each file.
// Usage: node scripts/update-engine-lock.mjs <build>   e.g. 26.8.3.1
// Build-time only; review the diff before committing.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://downloadarchive.documentfoundation.org/libreoffice/old';
const build = process.argv[2];
if (!build || !/^\d+\.\d+\.\d+\.\d+$/.test(build)) {
  console.error('usage: node scripts/update-engine-lock.mjs <build, e.g. 26.8.3.1>');
  process.exit(2);
}
const version = build.split('.').slice(0, 3).join('.');
const FILES = {
  'linux-x64': `deb/x86_64/LibreOffice_${build}_Linux_x86-64_deb.tar.gz`,
  'win32-x64': `win/x86_64/LibreOffice_${build}_Win_x86-64.msi`,
  'darwin-arm64': `mac/aarch64/LibreOffice_${build}_MacOS_aarch64.dmg`,
};

async function info(url) {
  const res = await fetch(`${url}.mirrorlist`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}.mirrorlist`);
  const text = (await res.text()).replace(/<[^>]*>/g, ' ');
  const size = /Size\s*:[^(]*\((\d+) bytes\)/.exec(text)?.[1];
  const sha256 = /SHA-256 Hash\s*:\s*([0-9a-f]{64})/i.exec(text)?.[1];
  if (!size || !sha256) throw new Error(`No size or SHA-256 on the mirrorlist page for ${url}`);
  return { url, sha256: sha256.toLowerCase(), size: Number(size) };
}

const lockPath = join(ROOT, 'engines.lock.json');
const lock = JSON.parse(await readFile(lockPath, 'utf8'));
const platforms = {};
for (const [platform, file] of Object.entries(FILES)) {
  platforms[platform] = await info(`${BASE}/${build}/${file}`);
  console.log(`${platform}: ${platforms[platform].size} bytes, ${platforms[platform].sha256}`);
}
lock.libreoffice = { version, build, platforms };
await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
console.log(`engines.lock.json: LibreOffice ${build}`);
