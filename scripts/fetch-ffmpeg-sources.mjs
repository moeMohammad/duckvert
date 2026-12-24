// Downloads the pinned FFmpeg Corresponding Source tarballs (GPL-3.0 section 6) listed in
// engines.lock.json and verifies their SHA-256 and size. Used by the release workflow so each
// GitHub Release offers the source matching its bundled FFmpeg builds beside the installers.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function fetchFfmpegSources(destDir, root = ROOT) {
  const lock = JSON.parse(readFileSync(join(root, 'engines.lock.json'), 'utf8'));
  const sources = lock.ffmpeg?.sources ?? [];
  if (sources.length === 0) throw new Error('engines.lock.json has no ffmpeg.sources entries.');
  mkdirSync(destDir, { recursive: true });
  const written = [];
  for (const s of sources) {
    const out = join(destDir, s.fileName);
    const tmp = `${out}.part`;
    rmSync(tmp, { force: true });
    const res = await fetch(s.url, {
      headers: { 'User-Agent': 'Duckvert-release' },
      redirect: 'follow',
    });
    if (!res.ok || !res.body) {
      throw new Error(`downloading ${s.url} failed with HTTP ${res.status}`);
    }
    const hash = createHash('sha256');
    let bytes = 0;
    const ws = createWriteStream(tmp);
    try {
      for await (const chunk of Readable.fromWeb(res.body)) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buf);
        bytes += buf.length;
        if (!ws.write(buf)) await new Promise((r) => ws.once('drain', r));
      }
      await pipeline(Readable.from([]), ws);
    } catch (err) {
      ws.destroy();
      rmSync(tmp, { force: true });
      throw err;
    }
    const digest = hash.digest('hex');
    const actualSize = statSync(tmp).size;
    if (actualSize !== s.size || bytes !== s.size) {
      rmSync(tmp, { force: true });
      throw new Error(`${s.fileName}: size ${actualSize} does not match expected ${s.size}`);
    }
    if (digest !== s.sha256) {
      rmSync(tmp, { force: true });
      throw new Error(`${s.fileName}: sha256 ${digest} does not match expected ${s.sha256}`);
    }
    renameSync(tmp, out);
    written.push(out);
    console.log(`ffmpeg-source: verified ${s.fileName} (${actualSize} bytes)`);
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dest = process.argv[2];
  if (!dest) {
    console.error('Usage: node scripts/fetch-ffmpeg-sources.mjs <dest-dir>');
    process.exit(1);
  }
  await fetchFfmpegSources(resolve(dest));
}
