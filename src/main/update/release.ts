// Reads the latest published release from GitHub and checks its signed checksum list. This and
// the downloader (engines/libreoffice/download.ts) are the app's only network code; neither sends
// credentials or cookies. Trust comes from the Ed25519 signature over SHA256SUMS, made in the
// release workflow with a key only that workflow holds, not from the transport or the host.
import { createPublicKey, verify } from 'node:crypto';
import { parseVersion } from '../../shared/update.ts';

export const UPDATE_REPO = 'moeMohammad/duckvert';
export const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const RELEASE_PAGE_PREFIX = `https://github.com/${UPDATE_REPO}/releases/`;
/** SPKI DER, base64. The private half is the UPDATE_SIGNING_KEY secret of the release workflow. */
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAxXeRYJUlPC6T3msguC3uj+VNJZw7XPISflBikK3bLNY=';
export const CHECKSUMS_NAME = 'SHA256SUMS';
export const SIGNATURE_NAME = 'SHA256SUMS.sig';

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface Release {
  version: string;
  pageUrl: string;
  assets: ReleaseAsset[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The parts of GitHub's release JSON the updater uses; null for drafts, pre-releases and junk. */
export function parseRelease(json: unknown, allowHttp = false): Release | null {
  if (!isRecord(json) || json.draft === true || json.prerelease === true) return null;
  const tag = json.tag_name;
  const page = json.html_url;
  if (typeof tag !== 'string' || !parseVersion(tag) || typeof page !== 'string') return null;
  const okUrl = (u: unknown): u is string => {
    if (typeof u !== 'string') return false;
    try {
      const p = new URL(u).protocol;
      return p === 'https:' || (allowHttp && p === 'http:');
    } catch {
      return false;
    }
  };
  if (!okUrl(page)) return null;
  const assets: ReleaseAsset[] = [];
  for (const a of Array.isArray(json.assets) ? json.assets : []) {
    if (!isRecord(a)) continue;
    const { name, browser_download_url: url, size } = a;
    if (typeof name !== 'string' || !okUrl(url)) continue;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) continue;
    assets.push({ name, url, size });
  }
  return { version: tag.replace(/^v/, ''), pageUrl: page, assets };
}

const HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'Duckvert-updater' };

/** The newest published (non-draft, non-pre-release) release; null if there is none yet. */
export async function fetchLatestRelease(o: {
  fetch: typeof fetch;
  url: string;
  signal?: AbortSignal;
  allowHttp?: boolean;
}): Promise<Release | null> {
  const res = await o.fetch(o.url, {
    headers: HEADERS,
    redirect: 'follow',
    ...(o.signal ? { signal: o.signal } : {}),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`the release service answered HTTP ${res.status}`);
  return parseRelease(await res.json(), o.allowHttp);
}

/** A small text asset (the checksum list or its signature), refusing anything over `max` bytes. */
export async function fetchSmallText(o: {
  fetch: typeof fetch;
  url: string;
  max: number;
  signal?: AbortSignal;
}): Promise<string> {
  const res = await o.fetch(o.url, {
    headers: { 'User-Agent': HEADERS['User-Agent'] },
    redirect: 'follow',
    ...(o.signal ? { signal: o.signal } : {}),
  });
  if (!res.ok) throw new Error(`downloading ${new URL(o.url).pathname} gave HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > o.max) throw new Error('a release checksum file is larger than expected');
  return data.toString('utf8');
}

/** Whether `signatureBase64` is the release key's Ed25519 signature over `checksums`. */
export function verifyChecksums(
  checksums: string,
  signatureBase64: string,
  publicKeyBase64: string = UPDATE_PUBLIC_KEY,
): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKeyBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (key.asymmetricKeyType !== 'ed25519') return false;
    const signature = Buffer.from(signatureBase64.trim(), 'base64');
    if (signature.length !== 64) return false;
    return verify(null, Buffer.from(checksums, 'utf8'), key, signature);
  } catch {
    return false;
  }
}
