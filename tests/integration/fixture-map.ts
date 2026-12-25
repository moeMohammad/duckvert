// Which fixture stands for each input format in the generated route tests.
import { hasFixture } from '../helpers/fixtures.ts';

/** Default fixture per format for convert routes. */
export const CONVERT_FIXTURE: Record<string, string> = {
  png: 'gradient.png',
  jpg: 'gradient.jpg',
  webp: 'gradient.webp',
  avif: 'gradient.avif',
  gif: 'gradient.gif',
  tiff: 'gradient.tiff',
  bmp: 'gradient.bmp',
  ico: 'gradient.ico',
  svg: 'sized.svg',
  heic: 'phone.heic',
  mp4: 'clip.mp4',
  mkv: 'clip-h264.mkv',
  webm: 'clip.webm',
  mov: 'clip.mov',
  avi: 'clip.avi',
  flv: 'clip.flv',
  wmv: 'clip.wmv',
  mpeg: 'clip.mpeg',
  '3gp': 'clip.3gp',
  ts: 'clip.ts',
  mp3: 'tone.mp3',
  wav: 'tone.wav',
  flac: 'tone.flac',
  m4a: 'tone.m4a',
  aac: 'tone.aac',
  ogg: 'tone.ogg',
  opus: 'tone.opus',
  aiff: 'tone.aiff',
  wma: 'tone.wma',
  doc: 'office/text.doc',
  docx: 'office/text.docx',
  odt: 'office/text.odt',
  rtf: 'office/text.rtf',
  txt: 'office/text.txt',
  xls: 'office/sheets.xls',
  xlsx: 'office/sheets.xlsx',
  ods: 'office/sheets.ods',
  ppt: 'slides.ppt',
  pptx: 'office/slides.pptx',
  odp: 'office/slides.odp',
  pdf: 'text.pdf',
  csv: 'people.csv',
  tsv: 'people.tsv',
  json: 'flat.json',
  yaml: 'anchors.yaml',
  xml: 'rich.xml',
  md: 'markup/doc.md',
  html: 'markup/page.html',
};

/** Larger fixtures for compress routes, where a tiny file is already optimal. */
export const COMPRESS_FIXTURE: Record<string, string> = {
  jpg: 'photo.jpg',
  webp: 'photo.webp',
  avif: 'photo.avif',
  png: 'photo.png',
  mp4: 'hq.mp4',
  mkv: 'hq.mkv',
  webm: 'hq.webm',
  mov: 'hq.mov',
  gif: 'hq.gif',
  mp3: 'hq.mp3',
  m4a: 'hq.m4a',
  aac: 'hq.aac',
  ogg: 'hq.ogg',
  opus: 'hq.opus',
  flac: 'hq.flac',
  pdf: 'images.pdf',
};

/** Codecs a target may hold with default options. MKV takes any, so it is not listed. */
export const EXPECTED_CODECS: Record<string, string[]> = {
  mp4: ['h264', 'hevc', 'av1'],
  mov: ['h264', 'hevc', 'av1'],
  webm: ['vp8', 'vp9', 'av1'],
  avi: ['mpeg4'],
  mp3: ['mp3'],
  wav: ['pcm_s16le'],
  flac: ['flac'],
  m4a: ['aac'],
  aac: ['aac'],
  ogg: ['vorbis'],
  opus: ['opus'],
  aiff: ['pcm_s16be'],
};

/** Fixtures the generator cannot make: committed by hand, or local and git-ignored. */
export const MISSING_REASON: Record<string, string> = {
  'phone.heic':
    'needs tests/fixtures/local/phone.heic, a photo taken on a phone (git-ignored: it has GPS data)',
  'slides.ppt':
    'made by the office tests from slides.odp with LibreOffice; run npm run fixtures with LibreOffice available',
};

export function fixtureFor(
  op: string,
  from: string,
): { name: string | null; skip: string | false } {
  const name =
    (op === 'compress' ? COMPRESS_FIXTURE[from] : undefined) ?? CONVERT_FIXTURE[from] ?? null;
  if (name === null) return { name, skip: false };
  if (!hasFixture(name))
    return { name, skip: MISSING_REASON[name] ?? `fixture ${name} missing; run npm run fixtures` };
  return { name, skip: false };
}
