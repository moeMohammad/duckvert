// Downloads the pinned FFmpeg Corresponding Source tarballs (GPL-3.0 section 6) listed in
// engines.lock.json and verifies their SHA-256 and size. Used by the release workflow so each
// GitHub Release offers the source matching its bundled FFmpeg builds beside the installers.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dest = process.argv[2];
if (!dest) {
  console.error('Usage: node scripts/fetch-ffmpeg-sources.mjs <dest-dir>');
  process.exit(1);
}
const lock = JSON.parse(readFileSync(new URL('../engines.lock.json', import.meta.url), 'utf8'));
const sources = lock.ffmpeg?.sources ?? [];
if (sources.length === 0) throw new Error('engines.lock.json has no ffmpeg.sources entries.');
mkdirSync(dest, { recursive: true });
for (const s of sources) {
  const res = await fetch(s.url, { headers: { 'User-Agent': 'Duckvert-release' } });
  if (!res.ok) throw new Error(`downloading ${s.url} failed with HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== s.size || digest !== s.sha256)
    throw new Error(
      `${s.fileName}: ${bytes.length} bytes with sha256 ${digest}, expected ${s.size} with ${s.sha256}`,
    );
  writeFileSync(join(dest, s.fileName), bytes);
  console.log(`ffmpeg-source: verified ${s.fileName} (${bytes.length} bytes)`);
}
