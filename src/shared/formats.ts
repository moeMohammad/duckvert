// The format catalogue (CONVERSIONS.md section 1). Shared by main, worker and renderer, so it
// imports nothing.

export type Category = 'image' | 'video' | 'audio' | 'document' | 'pdf' | 'markup' | 'data';
export type DocumentFamily = 'text' | 'spreadsheet' | 'presentation';

export interface Format {
  id: string;
  label: string;
  /** Lowercase, without the dot. The first one is used for output files. */
  extensions: string[];
  mime: string[];
  category: Category;
  /** Accepted as input only; never offered as a target. */
  readOnly?: boolean;
  family?: DocumentFamily;
  /** True when `src/main/inspect.ts` can recognise the format from its content. */
  signature?: boolean;
}

type Row = Omit<Format, 'id'>;

const ROWS: Record<string, Row> = {
  png: {
    label: 'PNG',
    extensions: ['png'],
    mime: ['image/png'],
    category: 'image',
    signature: true,
  },
  jpg: {
    label: 'JPEG',
    extensions: ['jpg', 'jpeg'],
    mime: ['image/jpeg'],
    category: 'image',
    signature: true,
  },
  webp: {
    label: 'WebP',
    extensions: ['webp'],
    mime: ['image/webp'],
    category: 'image',
    signature: true,
  },
  avif: {
    label: 'AVIF',
    extensions: ['avif'],
    mime: ['image/avif'],
    category: 'image',
    signature: true,
  },
  gif: {
    label: 'GIF',
    extensions: ['gif'],
    mime: ['image/gif'],
    category: 'image',
    signature: true,
  },
  tiff: {
    label: 'TIFF',
    extensions: ['tiff', 'tif'],
    mime: ['image/tiff'],
    category: 'image',
    signature: true,
  },
  bmp: {
    label: 'BMP',
    extensions: ['bmp'],
    mime: ['image/bmp'],
    category: 'image',
    signature: true,
  },
  heic: {
    label: 'HEIC',
    extensions: ['heic', 'heif'],
    mime: ['image/heic', 'image/heif'],
    category: 'image',
    readOnly: true,
    signature: true,
  },
  svg: {
    label: 'SVG',
    extensions: ['svg'],
    mime: ['image/svg+xml'],
    category: 'image',
    readOnly: true,
  },
  ico: {
    label: 'ICO',
    extensions: ['ico'],
    mime: ['image/x-icon', 'image/vnd.microsoft.icon'],
    category: 'image',
    signature: true,
  },

  mp4: {
    label: 'MP4',
    extensions: ['mp4', 'm4v'],
    mime: ['video/mp4'],
    category: 'video',
    signature: true,
  },
  mkv: {
    label: 'MKV',
    extensions: ['mkv'],
    mime: ['video/x-matroska'],
    category: 'video',
    signature: true,
  },
  webm: {
    label: 'WebM',
    extensions: ['webm'],
    mime: ['video/webm'],
    category: 'video',
    signature: true,
  },
  mov: {
    label: 'MOV',
    extensions: ['mov'],
    mime: ['video/quicktime'],
    category: 'video',
    signature: true,
  },
  avi: {
    label: 'AVI',
    extensions: ['avi'],
    mime: ['video/x-msvideo'],
    category: 'video',
    signature: true,
  },
  flv: {
    label: 'FLV',
    extensions: ['flv'],
    mime: ['video/x-flv'],
    category: 'video',
    readOnly: true,
    signature: true,
  },
  wmv: {
    label: 'WMV',
    extensions: ['wmv'],
    mime: ['video/x-ms-wmv'],
    category: 'video',
    readOnly: true,
    signature: true,
  },
  mpeg: {
    label: 'MPEG',
    extensions: ['mpeg', 'mpg'],
    mime: ['video/mpeg'],
    category: 'video',
    readOnly: true,
    signature: true,
  },
  '3gp': {
    label: '3GP',
    extensions: ['3gp'],
    mime: ['video/3gpp'],
    category: 'video',
    readOnly: true,
    signature: true,
  },
  ts: {
    label: 'MPEG-TS',
    extensions: ['ts'],
    mime: ['video/mp2t'],
    category: 'video',
    readOnly: true,
    signature: true,
  },

  mp3: {
    label: 'MP3',
    extensions: ['mp3'],
    mime: ['audio/mpeg'],
    category: 'audio',
    signature: true,
  },
  wav: {
    label: 'WAV',
    extensions: ['wav'],
    mime: ['audio/wav', 'audio/x-wav'],
    category: 'audio',
    signature: true,
  },
  flac: {
    label: 'FLAC',
    extensions: ['flac'],
    mime: ['audio/flac'],
    category: 'audio',
    signature: true,
  },
  m4a: {
    label: 'M4A',
    extensions: ['m4a'],
    mime: ['audio/mp4', 'audio/x-m4a'],
    category: 'audio',
    signature: true,
  },
  aac: {
    label: 'AAC',
    extensions: ['aac'],
    mime: ['audio/aac'],
    category: 'audio',
    signature: true,
  },
  ogg: {
    label: 'Ogg',
    extensions: ['ogg', 'oga'],
    mime: ['audio/ogg'],
    category: 'audio',
    signature: true,
  },
  opus: {
    label: 'Opus',
    extensions: ['opus'],
    mime: ['audio/opus'],
    category: 'audio',
    signature: true,
  },
  aiff: {
    label: 'AIFF',
    extensions: ['aiff', 'aif'],
    mime: ['audio/aiff', 'audio/x-aiff'],
    category: 'audio',
    signature: true,
  },
  wma: {
    label: 'WMA',
    extensions: ['wma'],
    mime: ['audio/x-ms-wma'],
    category: 'audio',
    readOnly: true,
    signature: true,
  },

  doc: {
    label: 'Word (DOC)',
    extensions: ['doc'],
    mime: ['application/msword'],
    category: 'document',
    family: 'text',
    signature: true,
  },
  docx: {
    label: 'Word (DOCX)',
    extensions: ['docx'],
    mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    category: 'document',
    family: 'text',
    signature: true,
  },
  odt: {
    label: 'OpenDocument Text (ODT)',
    extensions: ['odt'],
    mime: ['application/vnd.oasis.opendocument.text'],
    category: 'document',
    family: 'text',
    signature: true,
  },
  rtf: {
    label: 'Rich Text (RTF)',
    extensions: ['rtf'],
    mime: ['application/rtf', 'text/rtf'],
    category: 'document',
    family: 'text',
    signature: true,
  },
  txt: {
    label: 'Plain text (TXT)',
    extensions: ['txt'],
    mime: ['text/plain'],
    category: 'document',
    family: 'text',
  },
  xls: {
    label: 'Excel (XLS)',
    extensions: ['xls'],
    mime: ['application/vnd.ms-excel'],
    category: 'document',
    family: 'spreadsheet',
    signature: true,
  },
  xlsx: {
    label: 'Excel (XLSX)',
    extensions: ['xlsx'],
    mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    category: 'document',
    family: 'spreadsheet',
    signature: true,
  },
  ods: {
    label: 'OpenDocument Spreadsheet (ODS)',
    extensions: ['ods'],
    mime: ['application/vnd.oasis.opendocument.spreadsheet'],
    category: 'document',
    family: 'spreadsheet',
    signature: true,
  },
  ppt: {
    label: 'PowerPoint (PPT)',
    extensions: ['ppt'],
    mime: ['application/vnd.ms-powerpoint'],
    category: 'document',
    family: 'presentation',
    signature: true,
  },
  pptx: {
    label: 'PowerPoint (PPTX)',
    extensions: ['pptx'],
    mime: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    category: 'document',
    family: 'presentation',
    signature: true,
  },
  odp: {
    label: 'OpenDocument Presentation (ODP)',
    extensions: ['odp'],
    mime: ['application/vnd.oasis.opendocument.presentation'],
    category: 'document',
    family: 'presentation',
    signature: true,
  },

  pdf: {
    label: 'PDF',
    extensions: ['pdf'],
    mime: ['application/pdf'],
    category: 'pdf',
    signature: true,
  },

  md: {
    label: 'Markdown',
    extensions: ['md', 'markdown'],
    mime: ['text/markdown'],
    category: 'markup',
  },
  html: { label: 'HTML', extensions: ['html', 'htm'], mime: ['text/html'], category: 'markup' },

  csv: { label: 'CSV', extensions: ['csv'], mime: ['text/csv'], category: 'data' },
  tsv: { label: 'TSV', extensions: ['tsv'], mime: ['text/tab-separated-values'], category: 'data' },
  json: { label: 'JSON', extensions: ['json'], mime: ['application/json'], category: 'data' },
  yaml: {
    label: 'YAML',
    extensions: ['yaml', 'yml'],
    mime: ['application/yaml'],
    category: 'data',
  },
  xml: {
    label: 'XML',
    extensions: ['xml'],
    mime: ['application/xml', 'text/xml'],
    category: 'data',
  },
};

export const FORMATS: Record<string, Format> = Object.fromEntries(
  Object.entries(ROWS).map(([id, row]) => [id, { id, ...row }]),
);

const BY_EXTENSION = new Map<string, Format>();
for (const format of Object.values(FORMATS)) {
  for (const ext of format.extensions) BY_EXTENSION.set(ext, format);
}

/** Case-insensitive; accepts `'.png'` as well as `'png'`. */
export function formatFromExtension(ext: string): Format | undefined {
  const key = (ext.startsWith('.') ? ext.slice(1) : ext).toLowerCase();
  return key === '' ? undefined : BY_EXTENSION.get(key);
}

/**
 * Lowercase extension without the dot, or `''` when there is none. A leading dot alone does
 * not start an extension (`.env` has none), and a trailing dot leaves none (`name.`).
 */
export function extensionOf(fileName: string): string {
  const base = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function getFormat(id: string): Format | undefined {
  return Object.hasOwn(FORMATS, id) ? FORMATS[id] : undefined;
}
