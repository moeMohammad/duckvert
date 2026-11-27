// Shared PDF plumbing: pdf-lib for structure, pdfium (WebAssembly) for rendering and text.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFDocument } from '@cantoo/pdf-lib';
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

function looksEncrypted(bytes: Uint8Array): boolean {
  // The trailer of an encrypted file names an /Encrypt dictionary.
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 4096))).toString('latin1');
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 4096))).toString('latin1');
  return /\/Encrypt\s/.test(tail) || /\/Encrypt\s/.test(head);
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

/** Open with pdf-lib; a password-protected file fails with encrypted-pdf. */
export async function loadPdf(path: string): Promise<PDFDocument> {
  const bytes = await readPdfBytes(path);
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch (err) {
    const name = err instanceof Error ? err.constructor.name : '';
    if (/Encrypt/i.test(name) || looksEncrypted(bytes))
      throw new ConvertError('encrypted-pdf', ENCRYPTED);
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
    const message = err instanceof Error ? err.message : String(err);
    if (/password/i.test(message) || looksEncrypted(bytes))
      throw new ConvertError('encrypted-pdf', ENCRYPTED);
    throw new ConvertError('input-corrupt', `The PDF could not be opened: ${message}`);
  }
}

export async function openPdfium(path: string): Promise<PDFiumDocument> {
  const bytes = await readPdfBytes(path);
  return openPdfiumBytes(bytes);
}

export async function savePdf(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: true, updateFieldAppearances: false });
}

export const MM_TO_PT = 72 / 25.4;
export const PAGE_SIZES: Record<string, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};
