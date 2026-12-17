// Update status shared by main and the renderer, and the pure parts of the updater: version
// order, the release file for this platform, and the checksum list (IMPLEMENTATION.md section 23).

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

export interface UpdateStatus {
  state: UpdateState;
  /** The running version. */
  current: string;
  /** The newest published version, once a check has found one. */
  latest: string | null;
  /** The release page: notes, and the manual download when this copy cannot replace itself. */
  pageUrl: string | null;
  /** 0..1 while downloading. */
  progress: number | null;
  /** This copy can download and install the update itself. */
  canInstall: boolean;
  /** Why it cannot (a package manager install, a read-only folder), or what went wrong. */
  detail: string | null;
  /** When the last check finished (ms since the epoch). */
  checkedAt: number | null;
}

export function initialUpdateStatus(current: string): UpdateStatus {
  return {
    state: 'idle',
    current,
    latest: null,
    pageUrl: null,
    progress: null,
    canInstall: false,
    detail: null,
    checkedAt: null,
  };
}

interface Version {
  core: [number, number, number];
  pre: string[];
}

/** "v1.2.3-rc.1" → parts, or null for anything that is not semantic versioning. */
export function parseVersion(text: string): Version | null {
  const m = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    text.trim(),
  );
  if (!m) return null;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.') : [],
  };
}

/** Semantic-versioning order: negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${x ? b : a}`);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) return d;
  }
  // A pre-release sorts before its release.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d !== 0) return d;
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

export type InstallKind = 'nsis' | 'mac-bundle' | 'appimage';

/** The release file that updates this kind of install (names from electron-builder.yml). */
export function releaseAssetName(version: string, kind: InstallKind): string {
  const v = version.replace(/^v/, '');
  if (kind === 'nsis') return `Duckvert-${v}-x64.exe`;
  if (kind === 'mac-bundle') return `Duckvert-${v}-arm64.dmg`;
  return `Duckvert-${v}-x86_64.AppImage`;
}

/** `sha256sum` output ("<64 hex>  <name>" per line) → name → lower-case hash. */
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (m?.[1] && m[2]) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}
