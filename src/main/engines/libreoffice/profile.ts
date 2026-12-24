// LibreOffice fetches remote stylesheets, images and linked objects while it opens a document
// (an HTML file with a remote stylesheet did, in a test against 26.8). Duckvert's profile points
// LibreOffice's internet settings at a closed local port and turns on its untrusted-referer link
// block (which also covers Windows UNC paths such as \\server\share\a.png) plus macro and active
// content blocks. The settings are merged into the profile before every use, because LibreOffice
// rewrites the file on exit and a user could have changed them.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const INET = '/org.openoffice.Inet/Settings';
const SECURITY = '/org.openoffice.Office.Common/Security/Scripting';
const MANAGED_PATHS = [INET, SECURITY];
/** Port 9 (discard) on the loopback address: nothing listens, so every connection is refused. */
const DEAD_PROXY = { host: '127.0.0.1', port: 9 };

export const OFFLINE_SETTINGS: [string, string][] = [
  // 1 = manual proxy settings. (With 0, or with a system setting and no system proxy, the
  // test document's requests went out.)
  ['ooInetProxyType', '1'],
  ['ooInetHTTPProxyName', DEAD_PROXY.host],
  ['ooInetHTTPProxyPort', String(DEAD_PROXY.port)],
  ['ooInetHTTPSProxyName', DEAD_PROXY.host],
  ['ooInetHTTPSProxyPort', String(DEAD_PROXY.port)],
  ['ooInetFTPProxyName', DEAD_PROXY.host],
  ['ooInetFTPProxyPort', String(DEAD_PROXY.port)],
  ['ooInetNoProxy', ''],
];

export const SECURITY_SETTINGS: [string, string][] = [
  // Blocks external links (including file: and Windows \\server\share UNC paths) in documents
  // outside trusted locations; Duckvert's private profile has no trusted locations.
  // Note: DisableActiveContent is omitted because LibreOffice 26.8 aborts on HTML <iframe> export.
  ['BlockUntrustedRefererLinks', 'true'],
  ['DisableMacrosExecution', 'true'],
];

const HEADER =
  '<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n';

function item(path: string, name: string, value: string): string {
  return `<item oor:path="${path}"><prop oor:name="${name}" oor:op="fuse"><value>${value}</value></prop></item>`;
}

/** The registry file with Duckvert's internet and security settings replacing any existing ones. */
export function offlineRegistry(existing: string | null): string {
  const ours = [
    ...OFFLINE_SETTINGS.map(([n, v]) => item(INET, n, v)),
    ...SECURITY_SETTINGS.map(([n, v]) => item(SECURITY, n, v)),
  ].join('\n');
  const close = existing?.lastIndexOf('</oor:items>') ?? -1;
  if (!existing || close < 0) return `${HEADER}${ours}\n</oor:items>\n`;
  const kept = existing
    .slice(0, close)
    .split('\n')
    .filter((line) => !MANAGED_PATHS.some((p) => line.includes(`oor:path="${p}"`)))
    .join('\n')
    .replace(/\n*$/, '\n');
  return `${kept}${ours}\n</oor:items>\n`;
}

/** Writes the settings into `<profileDir>/user/registrymodifications.xcu` (atomically). */
export async function ensureOfflineProfile(profileDir: string): Promise<void> {
  const dir = join(profileDir, 'user');
  const file = join(dir, 'registrymodifications.xcu');
  await mkdir(dir, { recursive: true });
  let existing: string | null = null;
  try {
    existing = await readFile(file, 'utf8');
  } catch {
    existing = null;
  }
  const next = offlineRegistry(existing);
  if (next === existing) return;
  const tmp = `${file}.duckvert-tmp`;
  await writeFile(tmp, next);
  await rename(tmp, file);
}
