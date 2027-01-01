// Shared PDF plumbing: pdf-lib for structure, pdfium (WebAssembly) for rendering and text.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFDocument, PDFInvalidObject, PDFNull, PDFRef } from '@cantoo/pdf-lib';
import type { PDFiumDocument, PDFiumLibrary } from '@hyzyla/pdfium';
import { ConvertError } from '../../shared/jobs.ts';

let library: Promise<PDFiumLibrary> | null = null;

/** pdfium's WebAssembly is read from the package and handed over, so nothing is fetched. */
export function pdfium(): Promise<PDFiumLibrary> {
  library ??= (async () => {
    const require = createRequire(import.meta.url);
    const wasmBinary = await readFile(require.resolve('@hyzyla/pdfium/pdfium.wasm'));
    const { PDFiumLibrary: Lib } = await import('@hyzyla/pdfium');
    return Lib.init({ wasmBinary });
  })();
  return library;
}

const ENCRYPTED = 'This PDF is protected by a password. Remove the password and try again.';

/** pdf-lib and pdfium both name the password (or the encryption scheme) when they are locked out. */
function lockedOut(err: unknown): boolean {
  return /password|encrypt/i.test(err instanceof Error ? err.message : String(err));
}

/**
 * Parse with pdf-lib; an encrypted file is opened with the empty password. Many PDFs are
 * encrypted only to carry restrictions (no copying, no changes) and open in any viewer without
 * asking for a password; those are not password-protected. The document comes back decrypted.
 */
export async function parsePdf(bytes: Uint8Array): Promise<PDFDocument> {
  const options = { updateMetadata: false, throwOnInvalidObject: false };
  const asStored = await PDFDocument.load(bytes, { ...options, ignoreEncryption: true });
  if (!asStored.isEncrypted) return asStored;
  const doc = await PDFDocument.load(bytes, { ...options, password: '' });
  // pdf-lib also "decrypts" cross-reference streams, which are never encrypted, and then cannot
  // parse them. That loses the Info and ID entries, and saving would write the old stream back
  // with its /Encrypt entry, so the result would look encrypted to the next reader.
  const { trailerInfo } = doc.context;
  trailerInfo.Info ??= asStored.context.trailerInfo.Info;
  trailerInfo.ID ??= asStored.context.trailerInfo.ID;
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFInvalidObject && isXrefStream(object)) doc.context.delete(ref);
  }
  return doc;
}

function isXrefStream(object: PDFInvalidObject): boolean {
  const raw = new Uint8Array(object.sizeInBytes());
  object.copyBytesInto(raw, 0);
  const text = Buffer.from(raw).toString('latin1');
  return /\/Type\s*\/XRef\b/.test(text.split('stream', 1)[0] ?? '');
}

export async function readPdfBytes(path: string): Promise<Uint8Array> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    throw new ConvertError('input-unreadable', 'The file could not be read.');
  }
  if (!Buffer.from(bytes.subarray(0, 1024)).toString('latin1').includes('%PDF-')) {
    throw new ConvertError('input-corrupt', 'This file is not a PDF.');
  }
  return bytes;
}

/** Open with pdf-lib; a file that needs a password to open fails with encrypted-pdf. */
export async function loadPdf(path: string): Promise<PDFDocument> {
  const bytes = await readPdfBytes(path);
  let doc: PDFDocument;
  try {
    doc = await parsePdf(bytes);
  } catch (err) {
    if (lockedOut(err)) throw new ConvertError('encrypted-pdf', ENCRYPTED);
    throw new ConvertError('input-corrupt', `The PDF could not be read: ${(err as Error).message}`);
  }
  if (doc.isEncrypted) throw new ConvertError('encrypted-pdf', ENCRYPTED);
  // A truncated file can parse into an empty or broken page tree.
  let pages = 0;
  try {
    pages = doc.getPageCount();
  } catch {
    pages = 0;
  }
  if (pages === 0)
    throw new ConvertError(
      'input-corrupt',
      'The PDF has no readable pages. It may be damaged or cut short.',
    );
  await checkWithPdfium(bytes);
  return doc;
}

/** pdfium is stricter about damaged files than pdf-lib; use it to refuse those up front. */
async function checkWithPdfium(bytes: Uint8Array): Promise<void> {
  const doc = await openPdfiumBytes(bytes);
  doc.destroy();
}

async function openPdfiumBytes(bytes: Uint8Array): Promise<PDFiumDocument> {
  const lib = await pdfium();
  try {
    return await lib.loadDocument(bytes);
  } catch (err) {
    if (lockedOut(err)) throw new ConvertError('encrypted-pdf', ENCRYPTED);
    const message = err instanceof Error ? err.message : String(err);
    throw new ConvertError('input-corrupt', `The PDF could not be opened: ${message}`);
  }
}

export async function openPdfium(path: string): Promise<PDFiumDocument> {
  const bytes = await readPdfBytes(path);
  return openPdfiumBytes(bytes);
}

/**
 * copyPages follows every reference, so a link (or a form field shared with another page) would
 * bring whole pages into a file that must not hold them. This blanks the source's pages and their
 * annotations; the function it returns puts back the given pages (0-based) for one copy, then
 * blanks them again.
 */
export function isolatePages(src: PDFDocument) {
  const { context } = src;
  const pages = src.getPages().map((page) => {
    const annots = page.node.Annots()?.asArray() ?? [];
    return [page.ref, ...annots.filter((a) => a instanceof PDFRef)].map(
      (ref) => [ref, context.lookup(ref) ?? PDFNull] as const,
    );
  });
  const blank = (page: number) => {
    for (const [ref] of pages[page] ?? []) context.assign(ref, PDFNull);
  };
  pages.forEach((_, i) => {
    blank(i);
  });
  return async <T>(group: number[], copy: () => Promise<T>): Promise<T> => {
    for (const i of group) for (const [ref, object] of pages[i] ?? []) context.assign(ref, object);
    const result = await copy();
    group.forEach(blank);
    return result;
  };
}

/** PDFs the app printed itself, one after the other. (Merging users' files is `pdf-merge`.) */
export async function joinPdfs(paths: readonly string[], title: string): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setTitle(title);
  for (const path of paths) {
    const part = await parsePdf(await readPdfBytes(path));
    for (const page of await out.copyPages(part, part.getPageIndices())) out.addPage(page);
  }
  return savePdf(out);
}

export async function savePdf(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: true, updateFieldAppearances: false });
}

export const MM_TO_PT = 72 / 25.4;
export const PAGE_SIZES: Record<string, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};
