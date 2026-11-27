// LibreOffice fetches remote stylesheets, images and linked objects while it opens a document
// (an HTML file with a remote stylesheet did, in a test against 26.8). Duckvert's profile points
// LibreOffice's internet settings at a closed local port, so those fetches fail without leaving
// the machine. The settings are merged into the profile before every use, because LibreOffice
// rewrites the file on exit and a user could have changed them.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const INET = '/org.openoffice.Inet/Settings';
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

const HEADER =
  '<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n';

function item(name: string, value: string): string {
  return `<item oor:path="${INET}"><prop oor:name="${name}" oor:op="fuse"><value>${value}</value></prop></item>`;
}

/** The registry file with Duckvert's internet settings replacing any existing ones. */
export function offlineRegistry(existing: string | null): string {
  const ours = OFFLINE_SETTINGS.map(([n, v]) => item(n, v)).join('\n');
  const close = existing?.lastIndexOf('</oor:items>') ?? -1;
  if (!existing || close < 0) return `${HEADER}${ours}\n</oor:items>\n`;
  const kept = existing
    .slice(0, close)
    .split('\n')
    .filter((line) => !line.includes(`oor:path="${INET}"`))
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
