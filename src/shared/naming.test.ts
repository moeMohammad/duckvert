import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded } from '../../tests/helpers/seeded.ts';
import type { Op } from './jobs.ts';
import {
  fileSystemRules,
  MAX_NAME_BYTES,
  multiOutputNames,
  type NameRules,
  nameKey,
  outputStem,
  pickFreeName,
  sanitizeSegment,
  singleOutputName,
  splitName,
} from './naming.ts';

const POSIX: NameRules = { windows: false, caseInsensitive: false };
const MAC: NameRules = { windows: false, caseInsensitive: true };
const WIN: NameRules = { windows: true, caseInsensitive: true };

const bytes = (s: string) => new TextEncoder().encode(s).length;

test('U-NAM-01 photo.png to jpg gives photo.jpg', () => {
  assert.equal(singleOutputName('convert', 'photo.png', 'jpg', POSIX), 'photo.jpg');
  assert.equal(singleOutputName('convert', 'photo.png', 'jpg', WIN), 'photo.jpg');
});

test('U-NAM-02 only the last extension is replaced', () => {
  assert.deepEqual(splitName('archive.tar.png'), { stem: 'archive.tar', ext: 'png' });
  assert.equal(singleOutputName('convert', 'archive.tar.png', 'jpg', POSIX), 'archive.tar.jpg');
});

test('U-NAM-03 adds (1) when the name is taken, then (2), and continues past (9)', () => {
  assert.equal(pickFreeName('photo.jpg', [], POSIX), 'photo.jpg');
  assert.equal(pickFreeName('photo.jpg', ['photo.jpg'], POSIX), 'photo (1).jpg');
  assert.equal(pickFreeName('photo.jpg', ['photo.jpg', 'photo (1).jpg'], POSIX), 'photo (2).jpg');
  const taken = ['photo.jpg'];
  for (let n = 1; n <= 9; n++) taken.push(`photo (${n}).jpg`);
  assert.equal(pickFreeName('photo.jpg', taken, POSIX), 'photo (10).jpg');
});

test('U-NAM-04 a source already ending in (1) gets (1) appended, not renumbered', () => {
  assert.equal(singleOutputName('convert', 'name (1).png', 'ext', POSIX), 'name (1).ext');
  assert.equal(pickFreeName('name (1).ext', ['name (1).ext'], POSIX), 'name (1) (1).ext');
});

test('U-NAM-05 compress adds -compressed; merge adds -merged to the first input stem', () => {
  assert.equal(singleOutputName('compress', 'photo.jpg', 'jpg', POSIX), 'photo-compressed.jpg');
  assert.equal(singleOutputName('merge', 'part1.pdf', 'pdf', POSIX), 'part1-merged.pdf');
  assert.equal(outputStem('compress', 'photo.jpg'), 'photo-compressed');
  assert.equal(outputStem('merge', 'part1.pdf'), 'part1-merged');
  assert.equal(outputStem('convert', 'photo.jpg'), 'photo');
  assert.equal(outputStem('split', 'doc.pdf'), 'doc');
});

test('U-NAM-06 several outputs go in folder <stem> as <stem>-001.ext, padded to the count', () => {
  assert.equal(outputStem('split', 'doc.pdf'), 'doc');
  assert.deepEqual(multiOutputNames('doc', 'png', 3), [
    'doc-001.png',
    'doc-002.png',
    'doc-003.png',
  ]);
  assert.equal(multiOutputNames('doc', 'png', 999).at(-1), 'doc-999.png');
  const thousand = multiOutputNames('doc', 'png', 1000);
  assert.equal(thousand.length, 1000);
  assert.equal(thousand[0], 'doc-0001.png');
  assert.equal(thousand.at(-1), 'doc-1000.png');
  assert.equal(new Set(thousand).size, 1000);
  assert.deepEqual(multiOutputNames('doc', 'png', 0), []);
  assert.throws(() => multiOutputNames('doc', 'png', 1.5), RangeError);
  assert.throws(() => multiOutputNames('doc', 'png', -1), RangeError);
});

test('U-NAM-07 a folder name collision follows the same (1) rule', () => {
  assert.equal(pickFreeName('photos', ['photos'], POSIX, 'folder'), 'photos (1)');
  assert.equal(pickFreeName('photos', ['photos', 'photos (1)'], POSIX, 'folder'), 'photos (2)');
  // A folder name is not split at its last dot.
  assert.equal(pickFreeName('archive.tar', ['archive.tar'], POSIX, 'folder'), 'archive.tar (1)');
});

test('U-NAM-08 no extension, dot-files and a trailing dot keep their stem', () => {
  assert.deepEqual(splitName('README'), { stem: 'README', ext: '' });
  assert.deepEqual(splitName('.env'), { stem: '.env', ext: '' });
  assert.deepEqual(splitName('name.'), { stem: 'name', ext: '' });
  assert.deepEqual(splitName('.config.json'), { stem: '.config', ext: 'json' });
  assert.equal(singleOutputName('convert', 'README', 'pdf', POSIX), 'README.pdf');
  assert.equal(singleOutputName('convert', '.env', 'txt', POSIX), '.env.txt');
  assert.equal(singleOutputName('convert', 'name.', 'jpg', POSIX), 'name.jpg');
  assert.equal(singleOutputName('compress', '.env', 'txt', POSIX), '.env-compressed.txt');
  assert.equal(pickFreeName('.env', ['.env'], POSIX), '.env (1)');
  assert.equal(pickFreeName('README', ['README'], POSIX), 'README (1)');
  assert.equal(sanitizeSegment('name.', POSIX), 'name.');
  assert.equal(sanitizeSegment('', POSIX), 'file');
  assert.equal(sanitizeSegment('.', POSIX), 'file');
  assert.equal(sanitizeSegment('..', POSIX), 'file');
  assert.equal(singleOutputName('convert', '', 'jpg', POSIX), 'file.jpg');
});

test('U-NAM-09 a long stem is shortened to 255 bytes, keeping suffix and extension', () => {
  const ascii = singleOutputName('compress', `${'a'.repeat(300)}.jpg`, 'jpg', POSIX);
  assert.equal(bytes(ascii), MAX_NAME_BYTES);
  assert.ok(ascii.endsWith('a-compressed.jpg'));

  // Three-byte and four-byte characters are cut on code-point boundaries.
  for (const ch of ['漢', '🦆', 'é']) {
    const name = singleOutputName('compress', `${ch.repeat(200)}.png`, 'webp', POSIX);
    assert.ok(bytes(name) <= MAX_NAME_BYTES, `${ch}: ${bytes(name)} bytes`);
    assert.ok(name.endsWith(`${ch}-compressed.webp`));
    assert.equal(name.isWellFormed(), true);
    assert.ok(bytes(name) > MAX_NAME_BYTES - bytes(ch), 'shortened no more than needed');
  }

  const long = `${'b'.repeat(251)}.png`;
  assert.equal(sanitizeSegment(long, POSIX), long, 'exactly 255 bytes is kept');
  const free = pickFreeName(long, [long], POSIX);
  assert.ok(free.endsWith('b (1).png'));
  assert.ok(bytes(free) <= MAX_NAME_BYTES);

  const many = multiOutputNames('c'.repeat(255), 'png', 2);
  for (const name of many) assert.ok(bytes(name) <= MAX_NAME_BYTES);
  assert.ok(many[1]?.endsWith('c-002.png'));

  // An extension too long to keep is shortened along with the stem rather than overflowing.
  const hugeExt = sanitizeSegment(`x.${'e'.repeat(300)}`, POSIX);
  assert.equal(bytes(hugeExt), MAX_NAME_BYTES);
  assert.ok(hugeExt.startsWith('x.eee'));
});

test('U-NAM-10 Windows rules: reserved names, trailing dots and spaces, forbidden characters', () => {
  assert.equal(sanitizeSegment('CON', WIN), 'CON_');
  assert.equal(sanitizeSegment('nul', WIN), 'nul_');
  assert.equal(sanitizeSegment('CON.png', WIN), 'CON_.png');
  assert.equal(sanitizeSegment('com1.tar.gz', WIN), 'com1_.tar.gz');
  assert.equal(sanitizeSegment('LPT9', WIN), 'LPT9_');
  assert.equal(sanitizeSegment('CONSOLE.txt', WIN), 'CONSOLE.txt');
  assert.equal(singleOutputName('convert', 'COM1.docx', 'pdf', WIN), 'COM1_.pdf');
  assert.equal(singleOutputName('convert', 'aux.docx', 'pdf', WIN), 'aux_.pdf');
  assert.equal(pickFreeName('NUL', [], WIN, 'folder'), 'NUL_');

  assert.equal(sanitizeSegment('report. . ', WIN), 'report');
  assert.equal(sanitizeSegment('photo.png. ', WIN), 'photo.png');
  assert.equal(sanitizeSegment('...', WIN), 'file');
  assert.equal(sanitizeSegment('a<b>c:d"e/f\\g|h?i*j.txt', WIN), 'a_b_c_d_e_f_g_h_i_j.txt');
  assert.equal(sanitizeSegment('tab\there\u0001.txt', WIN), 'tab_here_.txt');

  // Outside Windows rules these are legal and kept, but separators never are.
  assert.equal(sanitizeSegment('CON.png', POSIX), 'CON.png');
  assert.equal(sanitizeSegment('a:b?.png', POSIX), 'a:b?.png');
  assert.equal(sanitizeSegment('a/b\\c\0d.png', POSIX), 'a_b_c_d.png');
});

test('U-NAM-11 the collision check is case-insensitive when told the file system is', () => {
  assert.equal(pickFreeName('Photo.JPG', ['photo.jpg'], MAC), 'Photo (1).JPG');
  assert.equal(pickFreeName('Photo.JPG', ['photo.jpg'], WIN), 'Photo (1).JPG');
  assert.equal(pickFreeName('Photo.JPG', ['photo.jpg'], POSIX), 'Photo.JPG');
  assert.equal(nameKey('Photo.JPG', MAC), nameKey('photo.jpg', MAC));
  assert.notEqual(nameKey('Photo.JPG', POSIX), nameKey('photo.jpg', POSIX));
  assert.deepEqual(fileSystemRules('win32'), WIN);
  assert.deepEqual(fileSystemRules('darwin'), MAC);
  assert.deepEqual(fileSystemRules('linux'), POSIX);
});

test('U-NAM-12 Unicode names are preserved; NFC and NFD forms of a name collide', () => {
  const nfc = 'café.png'.normalize('NFC');
  const nfd = 'café.png'.normalize('NFD');
  assert.notEqual(nfc, nfd);
  assert.equal(singleOutputName('convert', nfd, 'jpg', POSIX), 'café.jpg'.normalize('NFD'));
  assert.equal(singleOutputName('convert', '漢字 🦆.png', 'jpg', WIN), '漢字 🦆.jpg');
  assert.equal(nameKey(nfc, POSIX), nameKey(nfd, POSIX));
  assert.equal(pickFreeName(nfc, [nfd], POSIX), 'café (1).png'.normalize('NFC'));
  assert.equal(pickFreeName(nfd, [nfc], MAC), 'café (1).png'.normalize('NFD'));
});

const RESERVED = /^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$)$/i;

function assertValidSegment(name: string, rules: NameRules, context: string): void {
  assert.ok(name.length > 0, `${context}: empty`);
  assert.ok(name !== '.' && name !== '..', `${context}: ${name}`);
  assert.ok(!/[/\\\0]/.test(name), `${context}: separator in ${JSON.stringify(name)}`);
  assert.ok(bytes(name) <= MAX_NAME_BYTES, `${context}: ${bytes(name)} bytes`);
  if (rules.windows) {
    for (const ch of name) {
      const code = ch.codePointAt(0) ?? 0;
      assert.ok(code >= 0x20 && !'<>:"|?*'.includes(ch), `${context}: ${JSON.stringify(name)}`);
    }
    assert.ok(!/[. ]$/.test(name), `${context}: trailing dot or space in ${JSON.stringify(name)}`);
    const firstPart = name.split('.')[0]?.trimEnd() ?? '';
    assert.ok(!RESERVED.test(firstPart), `${context}: reserved ${JSON.stringify(name)}`);
  }
}

test('U-NAM-13 seeded fuzz (seed 1313, 500 cases): valid segment, free, no separators', () => {
  const rng = seeded(1313);
  const alphabet = 'ab .-()/\\:*?"<>|\0\t\nCONULPT19éé漢🦆';
  const ops: readonly Op[] = ['convert', 'compress', 'merge', 'split'];
  const ruleSets = [POSIX, MAC, WIN];
  const reserved = ['CON', 'nul', 'Com1', 'LPT9', 'aux'];
  for (let i = 0; i < 500; i++) {
    const rules = rng.pick(ruleSets);
    let desired = rng.string(rng.int(0, rng.bool() ? 12 : 300), alphabet);
    if (rng.int(0, 5) === 0) desired = `${rng.pick(reserved)}${rng.pick(['', '.png', ' .x', '.'])}`;
    const context = `case ${i} ${JSON.stringify(desired)} windows=${rules.windows}`;

    const clean = sanitizeSegment(desired, rules);
    assertValidSegment(clean, rules, context);
    assert.equal(sanitizeSegment(clean, rules), clean, `${context}: not idempotent`);

    const existing = [clean];
    for (let n = 1, extra = rng.int(0, 12); n <= extra; n++) {
      existing.push(pickFreeName(clean, existing, rules, rng.bool() ? 'file' : 'folder'));
    }
    if (rng.bool()) existing.push(clean.toUpperCase(), clean.normalize('NFD'));
    const free = pickFreeName(desired, existing, rules, rng.bool() ? 'file' : 'folder');
    assertValidSegment(free, rules, context);
    const keys = new Set(existing.map((name) => nameKey(name, rules)));
    assert.ok(!keys.has(nameKey(free, rules)), `${context}: ${JSON.stringify(free)} is taken`);

    const ext = rng.pick(['jpg', 'webp', '', 'tar.gz', 'a/b']);
    const single = singleOutputName(rng.pick(ops), desired, ext, rules);
    assertValidSegment(single, rules, `${context} single`);
  }
});
