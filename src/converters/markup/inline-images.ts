// Puts the pictures of an HTML page into the page itself. LibreOffice only links a picture that
// comes from a file, so a DOCX would point at the source's folder: the picture goes missing once
// the document is moved, and the author's path is in it.
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Warning } from '../../shared/jobs.ts';
import { decodeCharRefs } from './render.ts';

/** All pictures together; the page with them inside has to fit in memory a few times over. */
export const MAX_INLINE_BYTES = 100 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
};

// Quote-aware, so a `>` inside an attribute value does not end the tag early.
const IMG = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const SRC = /\ssrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i;

/**
 * Replaces the `src` of every picture inside `folderUrl` (the print window's rule: after
 * symlinks, in the source's folder or below it) with a data: URL. Any other `src` is taken out.
 */
export async function inlineImages(
  html: string,
  folderUrl: string,
  warnings: Warning[],
): Promise<string> {
  const folder = await realpath(fileURLToPath(folderUrl));
  let left = MAX_INLINE_BYTES;
  let missing = 0;

  const dataUrl = async (src: string): Promise<string | null> => {
    if (/^data:/i.test(src)) return src;
    try {
      const url = new URL(src, folderUrl);
      if (url.protocol !== 'file:' || url.hostname !== '') return null;
      const path = await realpath(fileURLToPath(url));
      const rel = relative(folder, path);
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
      const mime = MIME[extname(path).toLowerCase()];
      const { size } = await stat(path);
      if (!mime || size > left) return null;
      left -= size;
      return `data:${mime};base64,${(await readFile(path)).toString('base64')}`;
    } catch {
      return null;
    }
  };

  let out = '';
  let end = 0;
  for (const m of html.matchAll(IMG)) {
    const src = SRC.exec(m[0]);
    if (!src?.[1]) continue;
    const value = decodeCharRefs(src[1].replace(/^["']|["']$/g, '')).replace(/&amp;/gi, '&');
    const inline = await dataUrl(value.trim());
    if (inline === null) missing++;
    const tag = m[0].replace(SRC, () => (inline === null ? '' : ` src="${inline}"`));
    out += html.slice(end, m.index) + tag;
    end = m.index + m[0].length;
  }
  if (missing > 0) {
    warnings.push({
      code: 'images-left-out',
      message: `${missing} picture${missing === 1 ? ' was' : 's were'} left out: only pictures stored next to the source file can be put in the document.`,
    });
  }
  return out + html.slice(end);
}
