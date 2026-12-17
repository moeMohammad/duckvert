// HTML → PDF with Chromium. Untrusted HTML is loaded in a hidden window with scripts off, no
// preload, its own in-memory session, and every request blocked except local files inside the
// source's own folder. Calls are serialised: one page loads at a time.
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { PageSetup } from '../../converters/types.ts';

export const PRINT_PARTITION = 'print';

export const PRINT_WEB_PREFERENCES = {
  sandbox: true,
  javascript: false,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  webviewTag: false,
  // An in-memory partition: nothing from this window touches the app's own session.
  partition: PRINT_PARTITION,
  spellcheck: false,
  // The window is never shown. Without this, Chromium may throttle it as a background page:
  // on macOS CI, while LibreOffice started, the first load stalled past the 120 s limit.
  backgroundThrottling: false,
} as const;

export interface RequestInfo {
  url: string;
  resourceType: string;
}

function realOrResolved(p: string, real: (p: string) => string): string {
  const abs = resolve(p);
  const missing: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return missing.length === 0 ? real(cur) : join(real(cur), ...missing.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      missing.push(cur.slice(parent.length).replace(/^[\\/]+/, ''));
      cur = parent;
    }
  }
}

/**
 * Whether the print window may load this request: a file: URL inside one of `folders` (after
 * resolving `..` and symlinks), or a data: URL used as a sub-resource (an inline image).
 * Nothing else: no http, https, ws, ftp, blob or other schemes, and no file: URL with a host.
 */
export function isAllowedPrintRequest(
  req: RequestInfo,
  folders: readonly string[],
  real: (p: string) => string = realpathSync,
): boolean {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return false;
  }
  if (url.protocol === 'data:')
    return req.resourceType !== 'mainFrame' && req.resourceType !== 'subFrame';
  if (url.protocol !== 'file:') return false;
  // file://server/share is a network path (SMB on Windows).
  if (url.hostname !== '' && url.hostname !== 'localhost') return false;
  let path: string;
  try {
    path = fileURLToPath(url);
  } catch {
    return false;
  }
  if (/^[\\/]{2}/.test(path)) return false;
  const target = realOrResolved(path, real);
  return folders.some((folder) => {
    const rel = relative(realOrResolved(folder, real), target);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
}

const MM_PER_INCH = 25.4;

export interface PrintOptions {
  pageSize: PageSetup['pageSize'];
  landscape: boolean;
  printBackground: boolean;
  margins: { top: number; bottom: number; left: number; right: number };
}

/** PageSetup → Electron's printToPDF options (margins in inches). */
export function printOptions(page: PageSetup): PrintOptions {
  const inch = Math.max(0, page.marginMm) / MM_PER_INCH;
  return {
    pageSize: page.pageSize,
    landscape: page.landscape,
    printBackground: page.printBackground,
    margins: { top: inch, bottom: inch, left: inch, right: inch },
  };
}

export interface PrintWindow {
  load(url: string): Promise<void>;
  print(options: PrintOptions): Promise<Uint8Array>;
  /** Restrict requests to these folders until the next call. */
  allowFolders(folders: readonly string[]): void;
  destroy(): void;
}

export interface PrintHostDeps {
  createWindow(): PrintWindow;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  timeoutMs?: number;
}

export const PRINT_TIMEOUT_MS = 120_000;

export function createPrintHost(deps: PrintHostDeps) {
  let window: PrintWindow | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const timeoutMs = deps.timeoutMs ?? PRINT_TIMEOUT_MS;

  const once = async (
    htmlPath: string,
    outPath: string,
    page: PageSetup,
    folders: readonly string[],
  ): Promise<void> => {
    window ??= deps.createWindow();
    const w = window;
    w.allowFolders(folders);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The page took too long to load.')), timeoutMs);
    });
    try {
      await Promise.race([w.load(pathToFileURL(htmlPath).href), timeout]);
      const pdf = await Promise.race([w.print(printOptions(page)), timeout]);
      await deps.writeFile(outPath, pdf);
    } catch (err) {
      // A stuck page leaves the window in an unknown state; start fresh next time.
      w.destroy();
      if (window === w) window = null;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      w.allowFolders([]);
    }
  };

  return {
    printToPdf(
      htmlPath: string,
      outPath: string,
      page: PageSetup,
      folders: readonly string[],
    ): Promise<void> {
      const run = () => once(htmlPath, outPath, page, folders);
      const next = chain.then(run, run);
      chain = next.catch(() => {});
      return next;
    },
    close() {
      window?.destroy();
      window = null;
    },
  };
}
