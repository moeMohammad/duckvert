// Finds a working LibreOffice: a path from Settings, then the private copy, then the system.
// A candidate counts only if `--version` answers within 5 seconds. The answer is cached until
// Settings change or an install or removal happens.

import { run } from '../../../converters/lib/spawn.ts';
import { parseVersion, sofficeVersionArgs } from '../../../shared/soffice.ts';
import {
  type CandidateEnv,
  isSandboxedInstall,
  privateBinary,
  systemCandidates,
} from './candidates.ts';

export interface Found {
  path: string;
  version: string;
  source: 'custom' | 'private' | 'system' | 'test';
}

export interface LocateDeps extends CandidateEnv {
  customPath(): string | null;
  /** <userData>/engines/libreoffice */
  privateRoot: string;
  exists(path: string): boolean;
  /** Version string, or null if the binary does not answer. */
  probe?(path: string): Promise<string | null>;
  testHook?: { mode: 'missing' } | { mode: 'path'; path: string } | null;
}

export const VERSION_TIMEOUT_MS = 5000;

export async function probeVersion(
  path: string,
  timeoutMs = VERSION_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const r = await run(path, sofficeVersionArgs(), { captureStdout: true, timeoutMs, signal });
    return parseVersion(r.stdout);
  } catch {
    return null;
  }
}

/** Private copies: <privateRoot>/<version>/, newest first; unfinished `.tmp` folders are ignored. */
export function privateCandidates(d: LocateDeps): string[] {
  const versions = d
    .listDir(d.privateRoot)
    .filter((n) => /^\d+(\.\d+)*$/.test(n))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const out: string[] = [];
  for (const v of versions) {
    const bin = privateBinary(
      `${d.privateRoot}/${v}`.replace(/\//g, d.platform === 'win32' ? '\\' : '/'),
      d.platform,
      d.listDir,
    );
    if (bin) out.push(bin);
  }
  return out;
}

export function createLocator(d: LocateDeps) {
  const probe = d.probe ?? probeVersion;
  let cached: Promise<Found | null> | null = null;
  const find = async (): Promise<Found | null> => {
    if (d.testHook?.mode === 'path') {
      const v = await probe(d.testHook.path);
      return v ? { path: d.testHook.path, version: v, source: 'test' } : null;
    }
    // The "missing" test hook hides installs found on the system; a path the user chooses and a
    // private copy installed during the test still count, so every dialog path can be tested.
    const hidden = d.testHook?.mode === 'missing';
    const lists: [Found['source'], string[]][] = [
      ['custom', [d.customPath()].filter((p): p is string => Boolean(p))],
      ['private', privateCandidates(d)],
      ['system', hidden ? [] : systemCandidates(d)],
    ];
    for (const [source, paths] of lists) {
      for (const path of paths) {
        if (isSandboxedInstall(path) || !d.exists(path)) continue;
        const version = await probe(path);
        if (version) return { path, version, source };
      }
    }
    return null;
  };
  return {
    locate(): Promise<Found | null> {
      cached ??= find();
      return cached;
    },
    clear(): void {
      cached = null;
    },
  };
}

export type Locator = ReturnType<typeof createLocator>;
