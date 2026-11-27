// Downloads the pinned ffmpeg and ffprobe for this platform into resources/bin/<platform>-<arch>/,
// laid out as bin/ffmpeg, bin/ffprobe and (Linux shared build) lib/.
// Build-time only: the app itself never runs this. Every download is checked against
// engines.lock.json by size and SHA-256 before anything is extracted.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED_ENCODERS = [
  'libx264',
  'libx265',
  'libvpx-vp9',
  'libsvtav1',
  'libmp3lame',
  'libopus',
  'libvorbis',
  'aac',
  'flac',
];
const ALLOWED_HOSTS = new Set(['github.com', 'ffmpeg.martin-riedl.de']);

const platformKey = process.env.DUCKVERT_ENGINE_PLATFORM ?? `${process.platform}-${process.arch}`;
const force = process.argv.includes('--force');

async function main() {
  if (process.env.DUCKVERT_SKIP_ENGINES === '1') {
    console.log('engines:fetch skipped (DUCKVERT_SKIP_ENGINES=1)');
    return;
  }
  const lock = JSON.parse(await readFile(join(ROOT, 'engines.lock.json'), 'utf8'));
  const entry = lock.ffmpeg?.platforms?.[platformKey];
  if (!entry) {
    console.warn(`engines:fetch: no ffmpeg build pinned for ${platformKey}; skipping.`);
    return;
  }
  const binDir = join(ROOT, 'resources', 'bin', platformKey);
  const stampFile = join(binDir, '.lock-stamp');
  const stamp = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
  const exe = platformKey.startsWith('win32') ? '.exe' : '';
  if (!force && existsSync(stampFile) && (await readFile(stampFile, 'utf8')) === stamp) {
    if (
      existsSync(join(binDir, 'bin', `ffmpeg${exe}`)) &&
      existsSync(join(binDir, 'bin', `ffprobe${exe}`))
    ) {
      console.log(`engines:fetch: ffmpeg ${entry.version} already present for ${platformKey}`);
      return;
    }
  }
  await rm(binDir, { recursive: true, force: true });
  await mkdir(binDir, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), 'duckvert-engines-'));
  try {
    for (const file of entry.files) {
      const host = new URL(file.url).hostname;
      if (!ALLOWED_HOSTS.has(host)) throw new Error(`Host not allowed: ${host}`);
      const archive = join(work, decodeURIComponent(new URL(file.url).pathname.split('/').pop()));
      console.log(`engines:fetch: downloading ${file.url}`);
      await download(file.url, archive);
      const size = (await stat(archive)).size;
      if (size !== file.size)
        throw new Error(`Size mismatch for ${file.url}: ${size} != ${file.size}`);
      const hash = await sha256(archive);
      if (hash !== file.sha256) throw new Error(`SHA-256 mismatch for ${file.url}: ${hash}`);
      const outDir = join(work, `x-${Math.random().toString(36).slice(2)}`);
      await mkdir(outDir);
      for (const [name, member] of Object.entries(file.extract)) {
        // bsdtar (macOS, Windows) reads zip and tar; GNU tar on Linux reads the tar.xz.
        const r = spawnSync('tar', ['-xf', archive, '-C', outDir, member], { stdio: 'inherit' });
        if (r.status !== 0) throw new Error(`tar failed extracting ${member}`);
        const target = join(binDir, name);
        await mkdir(dirname(target), { recursive: true });
        await cp(join(outDir, member), target, { recursive: true, verbatimSymlinks: true });
      }
    }
    await tidy(binDir);
    verify(binDir, exe);
    await writeFile(stampFile, stamp);
    console.log(`engines:fetch: ffmpeg ${entry.version} installed in ${binDir}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
}

async function sha256(file) {
  const hash = createHash('sha256');
  const { createReadStream } = await import('node:fs');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

// Drop what the app does not run (ffplay, headers, pkg-config) and replace shared-library
// symlinks by the real file under its SONAME, so packaging never has to carry symlinks.
async function tidy(binDir) {
  const bin = join(binDir, 'bin');
  for (const name of await readdir(bin)) {
    if (name.startsWith('ffplay')) await rm(join(bin, name));
    else if (!name.endsWith('.dll')) await chmod(join(bin, name), 0o755);
  }
  const lib = join(binDir, 'lib');
  if (!existsSync(lib)) return;
  await rm(join(lib, 'pkgconfig'), { recursive: true, force: true });
  const names = await readdir(lib);
  for (const name of names) {
    if (!/\.so\.\d+$/.test(name)) continue;
    const full = join(lib, name);
    if (!(await lstat(full)).isSymbolicLink()) continue;
    const target = join(lib, await readlink(full));
    await unlink(full);
    await rename(target, full);
  }
  for (const name of await readdir(lib)) {
    const full = join(lib, name);
    if (!/\.so\.\d+$/.test(name) || (await lstat(full)).isSymbolicLink())
      await rm(full, { force: true });
  }
}

function verify(binDir, exe) {
  const ffmpeg = join(binDir, 'bin', `ffmpeg${exe}`);
  const version = spawnSync(ffmpeg, ['-hide_banner', '-version'], { encoding: 'utf8' });
  if (version.status !== 0) throw new Error(`ffmpeg -version failed: ${version.stderr}`);
  console.log(version.stdout.split('\n')[0]);
  const encoders = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (encoders.status !== 0) throw new Error(`ffmpeg -encoders failed: ${encoders.stderr}`);
  const missing = REQUIRED_ENCODERS.filter(
    (name) =>
      !new RegExp(`^\\s*\\S{6}\\s+${name.replace(/[-]/g, '\\-')}\\s`, 'm').test(encoders.stdout),
  );
  if (missing.length > 0) throw new Error(`ffmpeg is missing encoders: ${missing.join(', ')}`);
  const probe = spawnSync(join(binDir, 'bin', `ffprobe${exe}`), ['-hide_banner', '-version'], {
    encoding: 'utf8',
  });
  if (probe.status !== 0) throw new Error(`ffprobe -version failed: ${probe.stderr}`);
}

main().catch((err) => {
  console.error(`engines:fetch failed: ${err.message}`);
  process.exit(1);
});
