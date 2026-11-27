// LibreOffice --convert-to filter strings (pure). Passed as one argument each: no shell, so the
// spaces and parentheses need no quoting.
import { SHEETS, SLIDES } from './descriptor.ts';

export interface PdfOptions {
  pageRange: string;
  imageQuality: number;
  pdfa: boolean;
}

function exportFilter(from: string): string {
  if (SHEETS.includes(from)) return 'calc_pdf_Export';
  if (SLIDES.includes(from)) return 'impress_pdf_Export';
  return 'writer_pdf_Export';
}

export function pdfFilter(from: string, o: PdfOptions): string {
  const props: Record<string, { type: string; value: string }> = {
    Quality: { type: 'long', value: String(Math.round(o.imageQuality)) },
  };
  const range = o.pageRange.replace(/\s+/g, '');
  if (range !== '') props.PageRange = { type: 'string', value: range };
  if (o.pdfa) props.SelectPdfVersion = { type: 'long', value: '2' };
  return `pdf:${exportFilter(from)}:${JSON.stringify(props)}`;
}

const TARGET_FILTERS: Record<string, string> = {
  docx: 'docx:MS Word 2007 XML',
  odt: 'odt:writer8',
  rtf: 'rtf:Rich Text Format',
  // UTF-8 text rather than the system's legacy code page.
  txt: 'txt:Text (encoded):UTF8',
  xlsx: 'xlsx:Calc MS Excel 2007 XML',
  ods: 'ods:calc8',
  // Comma, double quote, UTF-8 (76), first line, default format, system language, quote only
  // where needed (not every text cell), detect special numbers, save cells as shown.
  csv: 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true',
  pptx: 'pptx:Impress MS PowerPoint 2007 XML',
  odp: 'odp:impress8',
};

export function convertFilter(from: string, to: string, pdf: PdfOptions): string {
  if (to === 'pdf') return pdfFilter(from, pdf);
  const f = TARGET_FILTERS[to];
  if (!f) throw new Error(`no filter for ${to}`);
  return f;
}

/** Input filter forcing how LibreOffice opens the file, where its guess is wrong. */
export function inputFilter(from: string, to: string): string | undefined {
  if (from === 'pdf' && to === 'docx') return 'writer_pdf_import';
  if (from === 'html') return 'HTML (StarWriter)';
  return undefined;
}
