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
};

/** Larger fixtures for compress routes, where a tiny file is already optimal. */
export const COMPRESS_FIXTURE: Record<string, string> = {
  jpg: 'photo.jpg',
  webp: 'photo.webp',
  avif: 'photo.avif',
  png: 'photo.png',
};

/** Fixtures the generator cannot make; they must be committed by hand. */
export const MISSING_REASON: Record<string, string> = {
  'phone.heic': 'needs a HEIC photo taken on a phone (committed fixture); see unfinished.md',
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
