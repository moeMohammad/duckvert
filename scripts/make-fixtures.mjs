// Generates test fixtures into tests/fixtures/generated/ (git-ignored). Every file stays well
// under 100 KB except the ones that test size handling on purpose, which are made sparse or
// solid so they compress. Run with `npm run fixtures`; existing files are kept unless --force.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'fixtures', 'generated');
const BIN = join(ROOT, 'resources', 'bin', `${process.platform}-${process.arch}`, 'bin');
const EXE = process.platform === 'win32' ? '.exe' : '';
const FFMPEG = join(BIN, `ffmpeg${EXE}`);
const force = process.argv.includes('--force');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);

if (force) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const made = [];
const path = (name) => join(OUT, name);
const want = (group, name) => (!only || only === group) && (force || !existsSync(path(name)));

function ffmpeg(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], {
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')} failed: ${r.stderr}`);
}

async function task(group, name, fn) {
  if (!want(group, name)) return;
  try {
    await fn(path(name));
  } catch (err) {
    rmSync(path(name), { force: true });
    throw err;
  }
  made.push(name);
}

// ---------- images ----------
const W = 64;
const H = 48;

function gradient(width = W, height = H, alpha = false) {
  const ch = alpha ? 4 : 3;
  const buf = Buffer.alloc(width * height * ch);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * ch;
      buf[i] = Math.round((x / (width - 1 || 1)) * 255);
      buf[i + 1] = Math.round((y / (height - 1 || 1)) * 255);
      buf[i + 2] = Math.round(((x + y) / (width + height - 2 || 1)) * 255);
      if (alpha) buf[i + 3] = x < width / 2 ? 255 : 64;
    }
  }
  return sharp(buf, { raw: { width, height, channels: ch } });
}

/** PNG chunk with a valid CRC. */
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A noisy photo-like image: compresses like a real photo, unlike a smooth gradient. */
function photo(width = 320, height = 240) {
  const buf = Buffer.alloc(width * height * 3);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const n = (rnd() - 0.5) * 60;
      buf[i] = Math.max(0, Math.min(255, 120 + 100 * Math.sin(x / 23) + n));
      buf[i + 1] = Math.max(0, Math.min(255, 110 + 90 * Math.cos(y / 17) + n));
      buf[i + 2] = Math.max(0, Math.min(255, 128 + 80 * Math.sin((x + y) / 31) + n));
    }
  }
  return sharp(buf, { raw: { width, height, channels: 3 } });
}

async function images() {
  const g = 'images';
  await task(g, 'photo.jpg', (p) => photo().jpeg({ quality: 95 }).toFile(p));
  await task(g, 'photo.webp', (p) => photo().webp({ quality: 95 }).toFile(p));
  await task(g, 'photo.avif', (p) => photo(200, 150).avif({ quality: 90 }).toFile(p));
  await task(g, 'photo.png', (p) => photo(160, 120).png().toFile(p));
  await task(g, 'gradient.png', (p) => gradient().png().toFile(p));
  await task(g, 'gradient.jpg', (p) => gradient().jpeg({ quality: 90 }).toFile(p));
  await task(g, 'gradient.webp', (p) => gradient().webp({ quality: 90 }).toFile(p));
  await task(g, 'gradient.avif', (p) => gradient().avif({ quality: 70 }).toFile(p));
  await task(g, 'gradient.tiff', (p) => gradient().tiff({ compression: 'lzw' }).toFile(p));
  await task(g, 'gradient.gif', (p) => gradient().gif().toFile(p));
  await task(g, 'gradient.bmp', (p) =>
    ffmpeg(['-i', path('gradient.png'), '-c:v', 'bmp', '-pix_fmt', 'bgr24', p]),
  );
  // An ICO with BMP entries (the old layout), made by ffmpeg's ICO muxer.
  await task(g, 'gradient.ico', (p) =>
    ffmpeg(['-i', path('gradient.png'), '-c:v', 'bmp', '-pix_fmt', 'bgra', '-f', 'ico', p]),
  );
  await task(g, 'transparent.png', (p) => gradient(W, H, true).png().toFile(p));
  await task(g, 'deep16.png', (p) => gradient().toColourspace('rgb16').png().toFile(p));
  await task(g, 'grey.jpg', (p) => gradient().greyscale().jpeg().toFile(p));
  await task(g, 'cmyk.jpg', (p) => gradient().toColourspace('cmyk').jpeg().toFile(p));
  await task(g, 'exif-rotated.jpg', (p) =>
    gradient()
      .withExif({
        IFD0: { Orientation: '6', Make: 'DuckvertTest', Copyright: 'test' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '51/1 30/1 0/1',
          GPSLongitudeRef: 'W',
          GPSLongitude: '0/1 7/1 0/1',
        },
      })
      .withMetadata({ orientation: 6 })
      .withXmp(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Duckvert</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>',
      )
      .jpeg()
      .toFile(p),
  );
  await task(g, 'p3.jpg', (p) => gradient().withIccProfile('p3').jpeg().toFile(p));
  const frames = async (n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(
        await sharp({
          create: {
            width: W,
            height: H,
            channels: 3,
            background: { r: (i * 50) % 256, g: 80, b: 255 - i * 40 },
          },
        })
          .png()
          .toBuffer(),
      );
    }
    return out;
  };
  await task(g, 'animated.gif', async (p) =>
    sharp(await frames(5), { join: { animated: true } })
      .gif({ delay: 100, loop: 0 })
      .toFile(p),
  );
  await task(g, 'animated.webp', async (p) =>
    sharp(await frames(5), { join: { animated: true } })
      .webp({ delay: 100, loop: 0 })
      .toFile(p),
  );
  await task(g, 'multipage.tiff', async (p) =>
    sharp(await frames(3), { join: { animated: true } })
      .tiff()
      .toFile(p),
  );
  await task(g, 'sized.svg', (p) =>
    writeFileSync(
      p,
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><rect width="64" height="48" fill="#3a7"/><circle cx="32" cy="24" r="16" fill="#fc0"/></svg>\n',
    ),
  );
  await task(g, 'viewbox.svg', (p) =>
    writeFileSync(
      p,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><rect width="120" height="90" fill="#37a"/><text x="10" y="50" font-size="20">Duck</text></svg>\n',
    ),
  );
  await task(g, 'pixel.png', (p) =>
    sharp({ create: { width: 1, height: 1, channels: 3, background: '#ff8800' } })
      .png()
      .toFile(p),
  );
  await task(g, 'huge-8000.png', (p) =>
    sharp({ create: { width: 8000, height: 8000, channels: 3, background: '#224466' } })
      .png({ compressionLevel: 9, palette: true, colours: 2 })
      .toFile(p),
  );
}

// ---------- hostile ----------
async function hostile() {
  const g = 'hostile';
  await task(g, 'empty.png', (p) => writeFileSync(p, ''));
  await task(g, 'text-named.png', (p) =>
    writeFileSync(p, 'this is just some text, not an image\n'.repeat(4)),
  );
  await task(g, 'png-named.jpg', (p) => writeFileSync(p, readFileSync(path('gradient.png'))));
  await task(g, 'truncated.jpg', (p) => {
    const jpg = readFileSync(path('gradient.jpg'));
    writeFileSync(p, jpg.subarray(0, Math.floor(jpg.length / 2)));
  });
  await task(g, 'bomb.png', (p) => {
    // A valid PNG header claiming 50,000 × 50,000 pixels with a tiny body.
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(50_000, 0);
    ihdr.writeUInt32BE(50_000, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const row = Buffer.alloc(1 + 50_000 * 3);
    const idat = deflateSync(row);
    writeFileSync(
      p,
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', idat),
        chunk('IEND', Buffer.alloc(0)),
      ]),
    );
  });
  await task(g, 'hostile.svg', (p) =>
    writeFileSync(
      p,
      `<?xml version="1.0"?>\n<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="48"><rect width="64" height="48" fill="#a33"/><text x="2" y="20">&xxe;</text><image href="http://127.0.0.1:9/remote.png" x="0" y="0" width="10" height="10"/></svg>\n`,
    ),
  );
}

// ---------- names ----------
export const NAME_VARIANTS = [
  'with spaces.png',
  `quote's "name".png`,
  'ünïcødé 文件 🦆.png',
  '-leading-dash.png',
  'trailing.dot..png',
  'semi;colon&amp.png',
  `${'long'.repeat(48)}name.png`,
  ...(process.platform === 'win32' ? [] : ['CON.png', 'new\nline.png']),
  // Windows forbids " in names; keep the apostrophe case there.
].map((n) => (process.platform === 'win32' ? n.replaceAll('"', '') : n));

async function names() {
  mkdirSync(path('names'), { recursive: true });
  for (const n of NAME_VARIANTS) {
    await task('names', join('names', n), (p) =>
      writeFileSync(p, readFileSync(path('gradient.png'))),
    );
  }
}

// ---------- video ----------
const V = ['-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=15:d=2'];
const A = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2'];
const A2 = ['-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2'];
const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '36', '-pix_fmt', 'yuv420p'];
const AAC = ['-c:a', 'aac', '-b:a', '48k'];

async function video() {
  const g = 'video';
  const both = [...V, ...A, '-map', '0:v', '-map', '1:a', '-shortest'];
  await task(g, 'clip.mp4', (p) =>
    ffmpeg([...both, ...H264, ...AAC, '-movflags', '+faststart', p]),
  );
  await task(g, 'clip-h264.mkv', (p) => ffmpeg([...both, ...H264, ...AAC, p]));
  await task(g, 'clip-vp9.mkv', (p) =>
    ffmpeg([
      ...both,
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '50',
      '-b:v',
      '0',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      p,
    ]),
  );
  await task(g, 'clip.webm', (p) =>
    ffmpeg([
      ...both,
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '50',
      '-b:v',
      '0',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      p,
    ]),
  );
  await task(g, 'clip.mov', (p) => ffmpeg([...both, ...H264, ...AAC, p]));
  await task(g, 'clip.avi', (p) =>
    ffmpeg([...both, '-c:v', 'mpeg4', '-q:v', '12', '-c:a', 'libmp3lame', '-b:a', '48k', p]),
  );
  await task(g, 'clip.flv', (p) => ffmpeg([...both, ...H264, ...AAC, p]));
  await task(g, 'clip.wmv', (p) =>
    ffmpeg([...both, '-c:v', 'wmv2', '-q:v', '12', '-c:a', 'wmav2', '-b:a', '48k', p]),
  );
  await task(g, 'clip.mpeg', (p) =>
    ffmpeg([
      ...both,
      '-c:v',
      'mpeg2video',
      '-q:v',
      '12',
      '-c:a',
      'mp2',
      '-b:a',
      '64k',
      '-f',
      'mpeg',
      p,
    ]),
  );
  await task(g, 'clip.3gp', (p) =>
    ffmpeg([
      ...V,
      ...A,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-shortest',
      ...H264,
      '-c:a',
      'aac',
      '-b:a',
      '32k',
      '-ac',
      '1',
      '-ar',
      '16000',
      p,
    ]),
  );
  await task(g, 'clip.ts', (p) => ffmpeg([...both, ...H264, ...AAC, '-f', 'mpegts', p]));
  await task(g, 'silent.mp4', (p) => ffmpeg([...V, ...H264, p]));
  await task(g, 'two-audio.mp4', (p) =>
    ffmpeg([
      ...V,
      ...A,
      ...A2,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:a',
      '-shortest',
      ...H264,
      ...AAC,
      p,
    ]),
  );
  await task(g, 'subtitled.mkv', (p) => {
    const srt = join(OUT, 'subs.srt');
    writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,500\nHello Duckvert\n');
    ffmpeg([
      ...V,
      ...A,
      '-i',
      srt,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:s',
      // Omit -shortest: FFmpeg 9.1 stalls waiting on sparse subtitle streams with it.
      ...H264,
      ...AAC,
      '-c:s',
      'srt',
      p,
    ]);
    rmSync(srt);
  });
  await task(g, 'chapters.mkv', (p) => {
    const meta = join(OUT, 'chapters.txt');
    writeFileSync(
      meta,
      ';FFMETADATA1\ntitle=Duckvert Test Title\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Two\n',
    );
    ffmpeg([
      ...V,
      ...A,
      '-i',
      meta,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map_metadata',
      '2',
      '-map_chapters',
      '2',
      '-shortest',
      ...H264,
      ...AAC,
      p,
    ]);
    rmSync(meta);
  });
  await task(g, 'hdr-hevc.mkv', (p) =>
    ffmpeg([
      ...V,
      '-vf',
      'setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084',
      '-c:v',
      'libx265',
      '-preset',
      'ultrafast',
      '-crf',
      '40',
      '-pix_fmt',
      'yuv420p10le',
      '-x265-params',
      'log-level=error',
      p,
    ]),
  );
  await task(g, 'vfr.mkv', (p) =>
    ffmpeg([
      ...both,
      '-vf',
      "setpts='if(lt(N,10),N/30/TB,(N-10)/10/TB+10/30/TB)'",
      '-fps_mode',
      'vfr',
      ...H264,
      ...AAC,
      p,
    ]),
  );
  await task(g, 'rotated.mp4', (p) => {
    const tmp = join(OUT, 'unrotated.mp4');
    ffmpeg([...both, ...H264, ...AAC, tmp]);
    ffmpeg(['-display_rotation', '90', '-i', tmp, '-c', 'copy', p]);
    rmSync(tmp);
  });
  await task(g, 'odd.mp4', (p) =>
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=321x241:r=15:d=2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '36',
      '-pix_fmt',
      'yuv444p',
      p,
    ]),
  );
  // High-quality sources for Compress, which must have something to remove.
  const HQ = [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=160x120:r=15:d=1.5',
    '-f',
    'lavfi',
    '-i',
    'anoisesrc=d=1.5:a=0.3:sample_rate=48000:seed=12345',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-shortest',
  ];
  await task(g, 'hq.mp4', (p) =>
    ffmpeg([
      ...HQ,
      '-c:v',
      'libx264',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      p,
    ]),
  );
  await task(g, 'hq.mkv', (p) =>
    ffmpeg([
      ...HQ,
      '-c:v',
      'libx264',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      p,
    ]),
  );
  await task(g, 'hq.mov', (p) =>
    ffmpeg([
      ...HQ,
      '-c:v',
      'libx264',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      p,
    ]),
  );
  await task(g, 'hq.webm', (p) =>
    ffmpeg([
      ...HQ,
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '8',
      '-b:v',
      '0',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libopus',
      '-b:a',
      '192k',
      p,
    ]),
  );
  await task(g, 'hq.gif', (p) =>
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x120:r=15:d=1',
      '-vf',
      'split[a][b];[a]palettegen[p];[b][p]paletteuse',
      p,
    ]),
  );
  await task(g, 'damaged.mp4', (p) => {
    const good = readFileSync(path('clip.mp4'));
    const bad = Buffer.from(good);
    // Wreck the moov box (faststart puts it at the front) while keeping the ftyp box intact.
    for (let i = 40; i < 600 && i < bad.length; i++) bad[i] = (bad[i] ?? 0) ^ 0x5a;
    writeFileSync(p, bad);
  });
  await task(g, 'playlist.ts', (p) =>
    writeFileSync(
      p,
      '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://127.0.0.1:9/evil.ts\n#EXTINF:10,\n/etc/passwd\n#EXT-X-ENDLIST\n',
    ),
  );
}

// ---------- audio ----------
async function audio() {
  const g = 'audio';
  await task(g, 'tone.mp3', (p) => ffmpeg([...A, '-c:a', 'libmp3lame', '-b:a', '96k', p]));
  await task(g, 'tone.wav', (p) => ffmpeg([...A, '-ar', '22050', '-c:a', 'pcm_s16le', p]));
  await task(g, 'tone.flac', (p) => ffmpeg([...A, '-ar', '22050', '-c:a', 'flac', p]));
  await task(g, 'tone.m4a', (p) => ffmpeg([...A, '-c:a', 'aac', '-b:a', '96k', p]));
  await task(g, 'tone.aac', (p) => ffmpeg([...A, '-c:a', 'aac', '-b:a', '96k', '-f', 'adts', p]));
  await task(g, 'tone.ogg', (p) => ffmpeg([...A, '-c:a', 'libvorbis', '-b:a', '96k', p]));
  await task(g, 'tone.opus', (p) => ffmpeg([...A, '-c:a', 'libopus', '-b:a', '96k', p]));
  await task(g, 'tone.aiff', (p) => ffmpeg([...A, '-ar', '22050', '-c:a', 'pcm_s16be', p]));
  await task(g, 'tone.wma', (p) => ffmpeg([...A, '-c:a', 'wmav2', '-b:a', '96k', p]));
  await task(g, 'tagged.mp3', (p) =>
    ffmpeg([
      ...A,
      '-i',
      path('gradient.png'),
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '96k',
      '-c:v',
      'png',
      '-disposition:v',
      'attached_pic',
      '-metadata',
      'title=Duck Song',
      '-metadata',
      'artist=Duckvert',
      '-metadata',
      'album=Fixtures',
      '-id3v2_version',
      '3',
      p,
    ]),
  );
  const NOISE = ['-f', 'lavfi', '-i', 'anoisesrc=d=2:a=0.3:sample_rate=44100:seed=12345'];
  await task(g, 'hq.mp3', (p) =>
    ffmpeg([...NOISE, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '320k', p]),
  );
  await task(g, 'hq.m4a', (p) => ffmpeg([...NOISE, '-ac', '1', '-c:a', 'aac', '-b:a', '256k', p]));
  await task(g, 'hq.aac', (p) =>
    ffmpeg([...NOISE, '-ac', '1', '-c:a', 'aac', '-b:a', '256k', '-f', 'adts', p]),
  );
  await task(g, 'hq.ogg', (p) =>
    ffmpeg([...NOISE, '-ac', '2', '-c:a', 'libvorbis', '-b:a', '320k', p]),
  );
  await task(g, 'hq.opus', (p) =>
    ffmpeg([...NOISE, '-ac', '1', '-c:a', 'libopus', '-b:a', '256k', p]),
  );
  await task(g, 'hq.flac', (p) =>
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=22050:duration=2',
      '-c:a',
      'flac',
      '-compression_level',
      '0',
      p,
    ]),
  );
  await task(g, 'mono-8k.wav', (p) =>
    ffmpeg([...A, '-ar', '8000', '-ac', '1', '-c:a', 'pcm_s16le', p]),
  );
  await task(g, 'hires.flac', (p) =>
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=96000:duration=0.5',
      '-c:a',
      'flac',
      '-sample_fmt',
      's32',
      '-bits_per_raw_sample',
      '24',
      p,
    ]),
  );
  await task(g, 'surround.flac', (p) =>
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=22050:duration=1',
      '-af',
      'pan=5.1|FL=c0|FR=c0|FC=c0|LFE=c0|BL=c0|BR=c0',
      '-c:a',
      'flac',
      p,
    ]),
  );
}

// ---------- pdf ----------
async function pdf() {
  const g = 'pdf';
  const { PDFDocument, StandardFonts, rgb } = await import('@cantoo/pdf-lib');
  const A4 = [595.28, 841.89];
  const LETTER = [612, 792];
  async function textDoc(pages) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const [i, size] of pages.entries()) {
      const page = doc.addPage(size);
      page.drawText(`Duckvert PDF fixture page ${i + 1}`, {
        x: 40,
        y: page.getHeight() - 60,
        size: 18,
        font,
        color: rgb(0.1, 0.1, 0.3),
      });
    }
    return doc;
  }
  const save = async (doc, p) => writeFileSync(p, await doc.save({ useObjectStreams: true }));
  await task(g, 'text.pdf', async (p) => save(await textDoc([A4]), p));
  await task(g, 'mixed.pdf', async (p) =>
    save(await textDoc([A4, LETTER, [A4[1], A4[0]], [LETTER[1], LETTER[0]], A4]), p),
  );
  await task(g, 'long.pdf', async (p) =>
    save(await textDoc(Array.from({ length: 300 }, () => A4)), p),
  );
  const jpeg = (w, h, q = 90) => photo(w, h).jpeg({ quality: q }).toBuffer();
  await task(g, 'images.pdf', async (p) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(LETTER);
    page.drawText('Duckvert image-heavy fixture', { x: 40, y: 750, size: 14, font });
    for (let i = 0; i < 4; i++) {
      const img = await doc.embedJpg(await jpeg(360, 270, 92));
      // 360 px drawn 1.2 in wide: 300 DPI.
      page.drawImage(img, {
        x: 40 + (i % 2) * 260,
        y: 420 - Math.floor(i / 2) * 220,
        width: 86.4,
        height: 64.8,
      });
    }
    await save(doc, p);
  });
  await task(g, 'scanned.pdf', async (p) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage(A4);
    const img = await doc.embedJpg(
      await sharp({ create: { width: 300, height: 420, channels: 3, background: '#f4f4f0' } })
        .composite([
          {
            input: Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="420"><text x="20" y="60" font-size="24">Scanned page</text></svg>',
            ),
          },
        ])
        .jpeg({ quality: 70 })
        .toBuffer(),
    );
    page.drawImage(img, { x: 0, y: 0, width: A4[0], height: A4[1] });
    await save(doc, p);
  });
  // One large JPEG (bigger than any Compress level keeps for an A4 page) and one small
  // FlateDecode RGB image, so both recompression paths of pdf-compress run.
  await task(g, 'photo-page.pdf', async (p) => {
    const doc = await textDoc([A4]);
    const big = await doc.embedJpg(await gradient(1900, 1425).jpeg({ quality: 70 }).toBuffer());
    doc.getPage(0).drawImage(big, { x: 40, y: 300, width: 515, height: 386 });
    const flat = await doc.embedPng(await gradient(160, 120).png().toBuffer());
    doc.getPage(0).drawImage(flat, { x: 40, y: 60, width: 240, height: 180 });
    await save(doc, p);
  });
  await task(g, 'cmyk.pdf', async (p) => {
    const doc = await textDoc([A4]);
    const img = await doc.embedJpg(
      await photo(200, 150).toColourspace('cmyk').jpeg({ quality: 90 }).toBuffer(),
    );
    doc.getPage(0).drawImage(img, { x: 40, y: 400, width: 200, height: 150 });
    await save(doc, p);
  });
  await task(g, 'form.pdf', async (p) => {
    const doc = await textDoc([A4, A4]);
    const form = doc.getForm();
    const name = form.createTextField('name');
    name.setText('Duckvert');
    name.addToPage(doc.getPage(0), { x: 40, y: 600, width: 200, height: 24 });
    form
      .createCheckBox('agree')
      .addToPage(doc.getPage(0), { x: 40, y: 560, width: 18, height: 18 });
    await save(doc, p);
  });
  await task(g, 'encrypted.pdf', async (p) => {
    const doc = await textDoc([A4]);
    doc.encrypt({ userPassword: 'secret', ownerPassword: 'owner' });
    writeFileSync(p, await doc.save());
  });
  // Encrypted with an empty user password: opens without asking, but copying and changes are
  // restricted. photo-page.pdf gives it an image for Compress to work on.
  await task(g, 'restricted.pdf', async (p) => {
    const doc = await PDFDocument.load(readFileSync(path('photo-page.pdf')));
    doc.setTitle('Restricted fixture');
    doc.encrypt({
      userPassword: '',
      ownerPassword: 'owner',
      permissions: { printing: 'highResolution', copying: false, modifying: false },
    });
    writeFileSync(p, await doc.save());
  });
  await task(g, 'truncated.pdf', (p) => {
    const full = readFileSync(path('mixed.pdf'));
    writeFileSync(p, full.subarray(0, Math.floor(full.length / 2)));
  });
  await task(g, 'v2.pdf', (p) => {
    const bytes = Buffer.from(readFileSync(path('text.pdf')));
    bytes.write('%PDF-2.0', 0, 'latin1');
    writeFileSync(p, bytes);
  });
  mkdirSync(path('names-pdf'), { recursive: true });
  for (const n of NAME_VARIANTS) {
    const pdfName = n.replace(/\.png$/, '.pdf');
    await task(g, join('names-pdf', pdfName), (p) =>
      writeFileSync(p, readFileSync(path('text.pdf'))),
    );
  }
}

// ---------- data ----------
async function data() {
  const g = 'data';
  const w = (name, text) => task(g, name, (p) => writeFileSync(p, text));
  await w(
    'people.csv',
    'name,age,city,active\r\nAda,36,London,true\r\nGrace,85,"New York, NY",false\r\n"Linus ""the"" Penguin",54,Helsinki,true\r\n',
  );
  await w(
    'quoted.csv',
    'id,note\n1,"line one\nline two"\n2,"comma, inside"\n3,"quote "" inside"\n',
  );
  await w('semicolon.csv', 'name;score\nAda;1,5\nGrace;2\n');
  await task(g, 'bom.csv', (p) =>
    writeFileSync(
      p,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('name,age\nAda,36\n')]),
    ),
  );
  await w('crlf.csv', 'a,b\r\n1,2\r\n3,4\r\n');
  await w('ragged.csv', 'a,b,c\n1,2\n3,4,5,6\n');
  await w('zeros.csv', 'zip,big,plain\n00123,12345678901234567890,42\n');
  await w('people.tsv', 'name\tage\nAda\t36\nGrace\t85\n');
  await w(
    'flat.json',
    JSON.stringify(
      [
        { name: 'Ada', age: 36, active: true },
        { name: 'Grace', age: 85, active: false },
      ],
      null,
      2,
    ),
  );
  await w(
    'nested.json',
    JSON.stringify(
      [
        { name: 'Ada', address: { city: 'London', zip: 'NW1' }, tags: ['math', 'code'] },
        { name: 'Grace', address: { city: 'New York' }, tags: [] },
      ],
      null,
      2,
    ),
  );
  await w('scalar.json', '42\n');
  await w('wrapped.json', JSON.stringify({ meta: { count: 2 }, items: [{ id: 1 }, { id: 2 }] }));
  await w(
    'anchors.yaml',
    'base: &b\n  colour: blue\n  size: 2\nitems:\n  - <<: *b\n    name: one\n  - <<: *b\n    name: two\n',
  );
  await w('multi.yaml', '---\nname: first\n---\nname: second\n');
  await w('norway.yaml', 'country: no\nswitch: on\nanswer: yes\nwhen: 2026-11-27\nzip: 01234\n');
  await w(
    'rich.xml',
    '<?xml version="1.0" encoding="UTF-8"?>\n<catalog xmlns:dc="http://purl.org/dc/elements/1.1/">\n  <book id="1"><dc:title>Ducks</dc:title><price>9.5</price><note><![CDATA[<b>bold</b> & more]]></note></book>\n  <book id="2"><dc:title>Geese</dc:title><price>12</price><note>mixed <i>content</i> here</note></book>\n</catalog>\n',
  );
  await w(
    'bomb.xml',
    '<?xml version="1.0"?>\n<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]>\n<lolz>&lol3;</lolz>\n',
  );
  await task(g, 'latin1.csv', (p) =>
    writeFileSync(p, Buffer.from('name,city\nJosé,Málaga\nZoë,Köln\n', 'latin1')),
  );
}

// ---------- office (only what cannot be committed) ----------
// ---------- markup ----------
async function markup() {
  const g = 'markup';
  mkdirSync(path('markup'), { recursive: true });
  const w = (name, text) => task(g, `markup/${name}`, (p) => writeFileSync(p, text));
  await task(g, 'markup/pic.png', (p) => gradient().png().toFile(p));
  await w(
    'doc.md',
    [
      '# Duck report',
      '',
      'Some *emphasis*, **strong** text and `inline code`.',
      '',
      '| Name | Count |',
      '|------|------:|',
      '| Mallard | 12 |',
      '| Teal | 3 |',
      '',
      '- [ ] count the ducks',
      '- [x] feed the ducks',
      '',
      '```js',
      "const quack = () => 'quack';",
      '```',
      '',
      '![A gradient](pic.png)',
      '',
      '<script>document.title = "SCRIPT-RAN"; document.body.innerHTML = "SCRIPT-RAN";</script>',
      '',
      'The end.',
      '',
    ].join('\n'),
  );
  await w(
    'page.html',
    '<!doctype html>\n<html><head><meta charset="utf-8"><title>Page</title><style>h1 { color: #036; } .box { background: #fde; padding: 1em; }</style></head>\n<body><h1>Page heading</h1><p class="box">A paragraph in a box.</p><img src="pic.png" alt="gradient"><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></body></html>\n',
  );
  await w(
    'intl.md',
    '# Ducks around the world\n\nArabic: مرحبا بالبط\n\nChinese: 你好，鸭子\n\nEmoji: 🦆🦆\n',
  );
}

async function office() {
  // A PowerPoint 97 file is over 400 KB however small its content, so it is made here, from the
  // committed slides.odp, with whichever LibreOffice the tests use.
  if (!want('office', 'slides.ppt')) return;
  const { testSoffice } = await import('../tests/helpers/libreoffice.ts');
  const soffice = testSoffice();
  if (!soffice) {
    console.warn('fixtures: no working LibreOffice; slides.ppt not made');
    return;
  }
  const work = join(OUT, '.ppt-work');
  mkdirSync(work, { recursive: true });
  const r = spawnSync(
    soffice,
    [
      '--headless',
      '--norestore',
      `-env:UserInstallation=${new URL(`file://${join(work, 'profile')}`).href}`,
      '--convert-to',
      'ppt:MS PowerPoint 97',
      '--outdir',
      work,
      join(ROOT, 'tests', 'fixtures', 'office', 'slides.odp'),
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`soffice failed: ${r.stderr}`);
  copyFileSync(join(work, 'slides.ppt'), path('slides.ppt'));
  rmSync(work, { recursive: true, force: true });
  made.push('slides.ppt');
}

const groups = { images, hostile, names, video, audio, pdf, data, markup, office };
for (const [name, fn] of Object.entries(groups)) {
  if (!only || only === name) await fn();
}

const manifest = {};
for (const f of made)
  manifest[f] = createHash('sha256')
    .update(readFileSync(path(f)))
    .digest('hex')
    .slice(0, 16);
console.log(`fixtures: ${made.length} written to ${OUT}`);
