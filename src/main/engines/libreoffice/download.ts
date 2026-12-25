// Fetches the pinned LibreOffice package and Duckvert's own updates (with update/release.ts, the
// app's only network code). Integrity comes from the SHA-256 the caller gives (engines.lock.json,
// or the signed checksum list of a release), not from the transport, so mirrors may redirect
// anywhere; no credentials or cookies are ever sent.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';

export type DownloadFailure =
  | 'cancelled'
  | 'http'
  | 'stalled'
  | 'network'
  | 'redirects'
  | 'size'
  | 'hash'
  | 'disk-full';

export class DownloadError extends Error {
  readonly reason: DownloadFailure;
  constructor(reason: DownloadFailure, message: string) {
    super(message);
    this.name = 'DownloadError';
    this.reason = reason;
  }
}

export interface DownloadOptions {
  url: string;
  /** Final path, in a folder that is created if missing; data goes to `${dest}.part` until it is
   *  complete and verified. */
  dest: string;
  size: number;
  sha256: string;
  signal?: AbortSignal;
  onProgress?(fraction: number): void;
  fetch?: typeof fetch;
  maxRedirects?: number;
  stallMs?: number;
  /** Automatic resumes after a dropped connection. */
  retries?: number;
}

const STATUS_TEXT: Record<number, string> = {
  403: 'access denied',
  404: 'not found',
  410: 'gone',
  500: 'server error',
  502: 'bad gateway',
  503: 'unavailable',
};

async function partSize(part: string): Promise<number> {
  try {
    return (await stat(part)).size;
  } catch {
    return 0;
  }
}

export async function sha256File(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });
  return hash.digest('hex');
}

/** Follow redirects by hand, so the count is bounded and a loop fails cleanly. */
async function request(o: DownloadOptions, offset: number, signal: AbortSignal): Promise<Response> {
  const doFetch = o.fetch ?? fetch;
  let url = o.url;
  const max = o.maxRedirects ?? 5;
  for (let hops = 0; hops <= max; hops++) {
    let res: Response;
    try {
      res = await doFetch(url, {
        redirect: 'manual',
        signal,
        credentials: 'omit',
        headers: offset > 0 ? { Range: `bytes=${offset}-` } : {},
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new DownloadError(
        'network',
        `The download server could not be reached (${(err as Error).message}).`,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel();
      if (!location)
        throw new DownloadError('http', 'The download server sent a redirect without a target.');
      url = new URL(location, url).href;
      if (!/^https?:$/.test(new URL(url).protocol))
        throw new DownloadError(
          'redirects',
          'The download was redirected to an unsupported address.',
        );
      continue;
    }
    return res;
  }
  throw new DownloadError('redirects', 'The download was redirected too many times.');
}

async function attempt(o: DownloadOptions, part: string, outer: AbortSignal): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  outer.addEventListener('abort', abort);
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, o.stallMs ?? 30_000);
  };
  let offset = await partSize(part);
  if (offset >= o.size) {
    await rm(part, { force: true });
    offset = 0;
  }
  try {
    arm();
    const res = await request(o, offset, controller.signal);
    if (res.status === 200) {
      offset = 0;
      const announced = Number(res.headers.get('content-length'));
      if (res.headers.has('content-length') && announced !== o.size) {
        await res.body?.cancel();
        throw new DownloadError(
          'size',
          `The server offers ${announced} bytes, but ${o.size} were expected.`,
        );
      }
    } else if (res.status === 206) {
      const total = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1];
      if (total !== undefined && Number(total) !== o.size) {
        await res.body?.cancel();
        throw new DownloadError(
          'size',
          `The server offers ${total} bytes, but ${o.size} were expected.`,
        );
      }
    } else {
      await res.body?.cancel();
      throw new DownloadError(
        'http',
        `The download server answered ${res.status} (${STATUS_TEXT[res.status] ?? 'error'}).`,
      );
    }
    if (!res.body) throw new DownloadError('network', 'The download server sent nothing.');
    const file = await open(part, offset === 0 ? 'w' : 'a');
    let written = offset;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        arm();
        written += chunk.byteLength;
        if (written > o.size)
          throw new DownloadError('size', 'The server sent more data than expected.');
        await file.write(chunk);
        o.onProgress?.(written / o.size);
      }
    } finally {
      await file.close();
    }
    if (written !== o.size)
      throw new DownloadError('network', 'The connection closed before the download finished.');
  } catch (err) {
    if (outer.aborted) throw new DownloadError('cancelled', 'The download was cancelled.');
    if (stalled) throw new DownloadError('stalled', 'The download stopped receiving data.');
    if (err instanceof DownloadError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC')
      throw new DownloadError('disk-full', 'There is not enough free disk space for the download.');
    throw new DownloadError(
      'network',
      `The connection was interrupted (${(err as Error).message}).`,
    );
  } finally {
    if (timer) clearTimeout(timer);
    outer.removeEventListener('abort', abort);
  }
}

export async function download(o: DownloadOptions): Promise<void> {
  const part = `${o.dest}.part`;
  const signal = o.signal ?? new AbortController().signal;
  const retries = o.retries ?? 2;
  await mkdir(dirname(o.dest), { recursive: true });
  for (let i = 0; ; i++) {
    try {
      await attempt(o, part, signal);
      break;
    } catch (err) {
      // A dropped connection resumes from what is already on disk; anything else is final.
      if (
        err instanceof DownloadError &&
        err.reason === 'network' &&
        i < retries &&
        !signal.aborted
      )
        continue;
      throw err;
    }
  }
  if (signal.aborted) throw new DownloadError('cancelled', 'The download was cancelled.');
  const actual = await sha256File(part, signal).catch((err) => {
    if (signal.aborted) throw new DownloadError('cancelled', 'The download was cancelled.');
    throw err;
  });
  if (actual !== o.sha256) {
    await rm(part, { force: true });
    throw new DownloadError(
      'hash',
      'The downloaded file does not match the expected checksum, so it was deleted.',
    );
  }
  await rename(part, o.dest);
}
