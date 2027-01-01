// Pictures of the pages in Merge. PDFs are untrusted, so they are opened in a worker of
// their own, apart from the job lanes: a preview never delays a conversion, and a file that
// crashes or hangs pdfium costs its own preview only. One page at a time.
import type { PdfPreview } from '../../shared/ipc.ts';
import type { WorkerProcess } from '../queue/worker-pool.ts';

export const PREVIEW_TIMEOUT_MS = 30_000;
export const PREVIEW_IDLE_MS = 60_000;
/** Far above a 320 px JPEG; anything larger did not come from our code. */
const MAX_IMAGE_BYTES = 1024 * 1024;

export interface PdfPreviews {
  /**
   * One page (1-based) and the page count. null when there is no preview: the file is damaged,
   * needs a password or is too slow, or it has no such page.
   */
  get(path: string, page: number): Promise<PdfPreview | null>;
  shutdown(): void;
}

export interface PdfPreviewDeps {
  fork(): WorkerProcess;
  log?: { warn(message: string, data?: unknown): void };
}

interface Live {
  proc: WorkerProcess;
  ready: Promise<void>;
  /** Called with each answer, and with null when the process ends. */
  answer: ((message: Record<string, unknown> | null) => void) | null;
}

function toPreview(m: Record<string, unknown>): PdfPreview | null {
  if (m.ok !== true) return null;
  const { pages, image } = m;
  if (!Number.isInteger(pages) || (pages as number) < 1) return null;
  if (!(image instanceof Uint8Array) || image.length === 0 || image.length > MAX_IMAGE_BYTES)
    return null;
  return {
    pages: pages as number,
    image: `data:image/jpeg;base64,${Buffer.from(image).toString('base64')}`,
  };
}

export function createPdfPreviews(deps: PdfPreviewDeps): PdfPreviews {
  let live: Live | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let last: Promise<unknown> = Promise.resolve();
  let nextId = 1;
  let closed = false;

  const stop = () => {
    if (idle) clearTimeout(idle);
    idle = null;
    const old = live;
    live = null;
    if (!old) return;
    old.answer?.(null);
    try {
      old.proc.kill();
    } catch {
      // Already gone.
    }
  };

  const start = (): Live => {
    const proc = deps.fork();
    const { promise: ready, resolve } = Promise.withResolvers<void>();
    const worker: Live = { proc, ready, answer: null };
    proc.onMessage((raw) => {
      if (typeof raw !== 'object' || raw === null) return;
      const m = raw as Record<string, unknown>;
      if (m.type === 'ready') resolve();
      else if (m.type === 'preview-result') worker.answer?.(m);
    });
    proc.onExit(() => {
      if (live === worker) live = null;
      worker.answer?.(null);
    });
    return worker;
  };

  const run = (path: string, page: number): Promise<PdfPreview | null> => {
    if (closed) return Promise.resolve(null);
    if (idle) clearTimeout(idle);
    idle = null;
    live ??= start();
    const worker = live;
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        deps.log?.warn('a PDF preview took too long', { path, page });
        stop();
      }, PREVIEW_TIMEOUT_MS);
      worker.answer = (m) => {
        if (m !== null && m.id !== id) return;
        worker.answer = null;
        clearTimeout(timer);
        if (live === worker) idle = setTimeout(stop, PREVIEW_IDLE_MS);
        resolve(m === null ? null : toPreview(m));
      };
      void worker.ready.then(() => {
        if (worker.answer) worker.proc.postMessage({ type: 'preview', id, path, page });
      });
    });
  };

  return {
    get(path, page) {
      const result = last.then(() => run(path, page));
      last = result;
      return result;
    },
    shutdown() {
      closed = true;
      stop();
    },
  };
}
