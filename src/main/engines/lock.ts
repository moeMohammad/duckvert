// The pinned engine downloads. The app can fetch only what this file names, verified by size
// and SHA-256, and only from The Document Foundation's hosts.
import { isPlainObject } from '../../shared/validate.ts';

export const ALLOWED_DOWNLOAD_HOSTS = [
  'downloadarchive.documentfoundation.org',
  'download.documentfoundation.org',
];

export interface PinnedDownload {
  version: string;
  build: string;
  url: string;
  sha256: string;
  size: number;
  fileName: string;
}

export type LockResult = { ok: true; value: PinnedDownload } | { ok: false; error: string };

/**
 * Read the LibreOffice entry for one platform. `allowLocalhost` is set only for a lock file
 * given through the unpackaged-only test hook, so tests can serve a fake package locally.
 */
export function parseLibreOfficeLock(
  json: unknown,
  platformKey: string,
  allowLocalhost = false,
): LockResult {
  if (!isPlainObject(json) || !isPlainObject(json.libreoffice))
    return { ok: false, error: 'No LibreOffice entry in the lock file.' };
  const lo = json.libreoffice;
  if (typeof lo.version !== 'string' || typeof lo.build !== 'string')
    return { ok: false, error: 'The lock file has no LibreOffice version.' };
  if (!isPlainObject(lo.platforms))
    return { ok: false, error: 'The lock file lists no platforms.' };
  const p = lo.platforms[platformKey];
  if (!isPlainObject(p))
    return { ok: false, error: `No LibreOffice download is pinned for ${platformKey}.` };
  if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256))
    return { ok: false, error: 'The pinned hash is malformed.' };
  if (typeof p.size !== 'number' || !Number.isSafeInteger(p.size) || p.size <= 0)
    return { ok: false, error: 'The pinned size is malformed.' };
  if (typeof p.url !== 'string') return { ok: false, error: 'The pinned URL is missing.' };
  let url: URL;
  try {
    url = new URL(p.url);
  } catch {
    return { ok: false, error: 'The pinned URL is malformed.' };
  }
  const local = allowLocalhost && url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (!local) {
    if (url.protocol !== 'https:') return { ok: false, error: 'The pinned URL is not HTTPS.' };
    if (!ALLOWED_DOWNLOAD_HOSTS.includes(url.hostname))
      return { ok: false, error: `The host ${url.hostname} is not allowed.` };
  }
  const fileName = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  if (!/^[\w.+-]+$/.test(fileName)) return { ok: false, error: 'The pinned file name is unusual.' };
  return {
    ok: true,
    value: {
      version: lo.version,
      build: lo.build,
      url: url.href,
      sha256: p.sha256,
      size: p.size,
      fileName,
    },
  };
}
