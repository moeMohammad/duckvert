// Every user-facing string, in plain language. Raw engine output belongs in "Details".
import type { ErrorCode, Job, WarningCode } from '../../../shared/jobs.ts';

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  'unsupported-route': 'This conversion is not supported. Choose another target format.',
  'input-unreadable':
    'The file could not be read. It may have been moved, deleted or locked by another program.',
  'input-corrupt':
    'The file seems to be damaged or is not what its name says. Check that it opens in another program.',
  'encrypted-pdf': 'This PDF is protected by a password. Remove the password and try again.',
  'shape-mismatch':
    'This data does not fit the chosen format. Details say why; JSON, YAML and XML take any structure.',
  'too-large': 'The file is too large to convert safely. Try a smaller file or a lower resolution.',
  'engine-missing':
    'LibreOffice is required for this conversion. Install it when asked, or in Settings → Engines.',
  'engine-failed': 'The conversion did not work. See Details for what the converter reported.',
  timeout:
    'The conversion took too long and was stopped. Try again; for Office documents the limit is in Settings.',
  'disk-full': 'There is not enough free disk space. Free some space and try again.',
  'permission-denied': 'The app is not allowed to write there. Choose another output folder.',
  cancelled: 'Cancelled.',
  internal: 'Something went wrong inside the app. See Details.',
};

export const WARNING_MESSAGES: Record<WarningCode, string> = {
  'target-size-missed': 'Could not reach the size limit; the smallest version was kept.',
  'skipped-existing': 'A file with that name already exists, so nothing was written.',
  'first-frame-only': 'Only the first frame of the animation was kept.',
  'first-page-only': 'Only the first page was converted.',
  'hdr-not-tone-mapped': 'HDR video was not tone-mapped; colours may look washed out.',
  'subtitles-dropped': 'Some subtitles could not be kept in this format.',
  'ico-size-skipped': 'Icon sizes larger than the image were left out.',
  'extra-columns': 'Some rows had more cells than the header; extra columns were added.',
  'used-nested-array': 'The table was taken from the single list inside the data.',
  'large-integer-as-text': 'Very large numbers were kept as text so no digits are lost.',
  'encoding-not-utf8': 'The file does not look like UTF-8 text; some characters may be wrong.',
  'xml-names-sanitised': 'Some field names were changed to be valid XML.',
  'images-left-out': 'Some pictures could not be put in the document.',
  'cell-errors': 'Cells with spreadsheet errors were left empty.',
  'formulas-not-calculated': 'Some formulas had no saved result and were left empty.',
  'skipped-non-worksheet': 'Chart and macro sheets were skipped.',
  'text-truncated': 'Some very long text was shortened to fit.',
  'no-text-layer': 'This PDF has no text layer (it may be scanned), so the text file is empty.',
};

export const UI = {
  appName: 'Duckvert',
  screens: { convert: 'Convert', compress: 'Compress', pdf: 'PDF tools', settings: 'Settings' },
  dropHint: 'Drop files or folders here',
  addFiles: 'Add files…',
  start: 'Start',
  cancelAll: 'Cancel all',
  clearFinished: 'Clear finished',
  clearList: 'Clear list',
  convertAllTo: 'Convert all to',
  chooseTarget: 'Choose format',
  options: 'Options',
  remove: 'Remove',
  cancel: 'Cancel',
  retry: 'Retry',
  details: 'Details',
  showInFolder: 'Show in folder',
  open: 'Open',
  copy: 'Copy',
  copied: 'Copied',
  close: 'Close',
  outputBeside: 'Next to the originals',
  outputFolder: 'Save to…',
  outputLabel: 'Output',
  unsupportedTitle: 'Not supported',
  alreadyOptimal: 'Already optimised — no smaller file was written.',
  compressSettings: 'Compression',
  filesToCompress: 'Files to compress',
  notCompressibleTitle: 'Cannot be compressed',
  notCompressible: (format: string, suggestion: string | null) =>
    suggestion
      ? `${format} files are not compressed here. Convert them to ${suggestion} instead, which is much smaller.`
      : `${format} files are not compressed here. Convert them to a smaller format instead.`,
  convertInstead: 'Convert instead',
  about: {
    title: 'About',
    version: (v: string) => `Duckvert ${v}`,
    runtime: (electron: string, chrome: string) => `Electron ${electron}, Chromium ${chrome}`,
    ffmpeg: (v: string | null) => `ffmpeg ${v ?? 'not found'}`,
    licences: 'Third-party licences',
    noLicences: 'The licence list is written when the app is built (npm run build).',
  },
  update: {
    title: 'Updates',
    autoCheck: 'Check for new versions automatically',
    autoCheckDetail:
      'Duckvert asks GitHub for the latest release when it starts and every few hours. Nothing about you or your files is sent.',
    checkNow: 'Check now',
    checking: 'Checking for updates…',
    upToDate: (v: string) => `Duckvert ${v} is the latest version.`,
    available: (v: string) => `Duckvert ${v} is available.`,
    installRestart: 'Update and restart',
    downloading: (pct: number) => `Downloading the update… ${pct}%`,
    installing: 'Installing the update. Duckvert will restart.',
    releasePage: 'What’s new',
    downloadPage: 'Open the download page',
    later: 'Later',
    failed: 'Update failed',
    tryAgain: 'Try again',
    never: 'Not checked yet.',
    lastChecked: (when: string) => `Last checked ${when}.`,
  },
  integration: {
    title: 'File manager',
    toggle: 'Show “Convert with Duckvert” when right-clicking files',
    checking: 'Checking…',
  },
  pages: {
    toggle: 'Show and arrange pages',
    title: 'Pages',
    help: 'Drag pages into any order, or remove the ones you do not need. With the keyboard: arrow keys choose a page, Alt and an arrow key move it, Delete removes it.',
    reset: 'Reset pages',
    noPreview: 'No preview',
    short: (page: number | null) => (page === null ? 'All pages' : `Page ${page.toLocaleString()}`),
    label: (name: string, page: number | null) =>
      page === null ? `All pages of ${name}` : `Page ${page.toLocaleString()} of ${name}`,
    position: (label: string, at: number, total: number) =>
      `${label}, ${at.toLocaleString()} of ${total.toLocaleString()} in the merged PDF`,
    count: (used: number, all: number) => {
      const pages = all === 1 ? '1 page' : `${all.toLocaleString()} pages`;
      return used === all ? pages : `${used.toLocaleString()} of ${pages}`;
    },
    moved: (label: string, at: number, total: number) =>
      `${label} moved to ${at.toLocaleString()} of ${total.toLocaleString()}`,
    removed: (label: string) => `${label} removed`,
  },
  status: {
    queued: 'Waiting',
    'waiting-engine': 'Waiting for LibreOffice',
    running: 'Converting',
    done: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled',
  },
  engines: {
    neededTitle: 'LibreOffice is needed',
    neededBody:
      'Office documents are converted with LibreOffice, which is not installed on this computer. Duckvert can download a private copy that only it uses. It does not change anything else on your system.',
    source: (host: string) => `Source: The Document Foundation (${host})`,
    size: (size: string, version: string) => `Download: ${size} (LibreOffice ${version})`,
    download: 'Download',
    chooseExisting: 'Choose existing install…',
    notNow: 'Not now',
    cancelDownload: 'Cancel download',
    manualPage: 'Download LibreOffice yourself',
    phases: {
      download: 'Downloading…',
      verify: 'Checking the download…',
      extract: 'Unpacking…',
      test: 'Testing…',
    },
    installed: 'LibreOffice is ready.',
    failed: 'LibreOffice could not be installed.',
    unavailable: 'No download is available for this system.',
    settingsTitle: 'Engines',
    ffmpeg: 'ffmpeg',
    libreoffice: 'LibreOffice',
    notFound: 'Not found',
    remove: 'Remove private copy',
    install: 'Download private copy',
    useAutomatic: 'Find automatically',
    sources: {
      custom: 'Chosen by you',
      private: 'Private copy',
      system: 'Installed on this computer',
      test: 'Test',
    },
  },
  truncated: (n: number) => `Only the first ${n.toLocaleString()} files were added.`,
  announceDone: (done: number, failed: number) =>
    failed > 0 ? `${done} finished, ${failed} failed.` : `${done} finished.`,
} as const;

export function errorMessage(code: string | undefined): string {
  if (code && Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code as ErrorCode];
  return ERROR_MESSAGES.internal;
}

/**
 * The plain message plus the reason the converter gave, unless the two say the same thing. It
 * starts with the file's name when the job knows which of its files failed.
 */
export function failureText(error: Job['error']): string {
  const plain = errorMessage(error?.code);
  const detail = error?.message;
  const text = detail && detail !== plain ? `${plain} ${detail}` : plain;
  const name = error?.file?.split(/[\\/]/).pop();
  return name ? `${name}: ${text}` : text;
}
