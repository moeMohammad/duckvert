// Generates test fixtures into tests/fixtures/generated/ (git-ignored). Every file stays well
// under 100 KB except the ones that test size handling on purpose, which are made sparse or
// solid so they compress. Run with `npm run fixtures`; existing files are kept unless --force.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')} failed: ${r.stderr}`);
}

async function task(group, name, fn) {
  if (!want(group, name)) return;
  await fn(path(name));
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
].filter((n) => process.platform !== 'win32' || !/["]/.test(n));

async function names() {
  mkdirSync(path('names'), { recursive: true });
  for (const n of NAME_VARIANTS) {
    await task('names', join('names', n), (p) =>
      writeFileSync(p, readFileSync(path('gradient.png'))),
    );
  }
}

const groups = { images, hostile, names };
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
