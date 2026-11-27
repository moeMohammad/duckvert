// Reads the Electron fuse wire back from a binary, so the packaged app's fuses can be checked
// without a package. Layout: sentinel, version byte, length byte, then one byte per fuse
// ('0' off, '1' on, 'r' removed).
import { readFileSync } from 'node:fs';

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');

export const FUSE_NAMES = [
  'RunAsNode',
  'EnableCookieEncryption',
  'EnableNodeOptionsEnvironmentVariable',
  'EnableNodeCliInspectArguments',
  'EnableEmbeddedAsarIntegrityValidation',
  'OnlyLoadAppFromAsar',
  'LoadBrowserProcessSpecificV8Snapshot',
  'GrantFileProtocolExtraPrivileges',
] as const;

export type FuseState = 'on' | 'off' | 'removed' | 'unknown';

export function readFuses(binary: string): Record<string, FuseState> {
  const data = readFileSync(binary);
  const at = data.indexOf(SENTINEL);
  if (at < 0) throw new Error(`No fuse sentinel in ${binary}`);
  const pos = at + SENTINEL.length;
  const version = data[pos];
  const length = data[pos + 1] ?? 0;
  if (version !== 1) throw new Error(`Unknown fuse wire version ${version}`);
  const out: Record<string, FuseState> = {};
  for (let i = 0; i < length; i++) {
    const byte = data[pos + 2 + i];
    const state: FuseState =
      byte === 0x31 ? 'on' : byte === 0x30 ? 'off' : byte === 0x72 ? 'removed' : 'unknown';
    out[FUSE_NAMES[i] ?? `Fuse${i}`] = state;
  }
  return out;
}
