// Where to look for an installed LibreOffice, per platform. Pure, so all three lists are
// tested on any OS.
import { posix, win32 } from 'node:path';

export interface CandidateEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  /** Directory listing, for /opt/libreoffice* on Linux. */
  listDir(dir: string): string[];
  /** Registry value HKLM\SOFTWARE\LibreOffice\UNO\InstallPath, if any (Windows). */
  registryInstallPath?: string | null;
}

/** Flatpak and Snap copies cannot read arbitrary user files, so they are never used. */
export function isSandboxedInstall(path: string): boolean {
  return /\/snap\/|\/var\/lib\/flatpak\/|\/\.local\/share\/flatpak\/|\/app\/libreoffice/.test(
    path.replace(/\\/g, '/'),
  );
}

export function systemCandidates(c: CandidateEnv): string[] {
  const out: string[] = [];
  if (c.platform === 'win32') {
    const roots = [c.env.ProgramFiles, c.env['ProgramFiles(x86)'], c.env.ProgramW6432].filter(
      (x): x is string => Boolean(x),
    );
    for (const r of [...new Set(roots)])
      out.push(win32.join(r, 'LibreOffice', 'program', 'soffice.com'));
    if (c.registryInstallPath) out.push(win32.join(c.registryInstallPath, 'soffice.com'));
  } else if (c.platform === 'darwin') {
    out.push('/Applications/LibreOffice.app/Contents/MacOS/soffice');
    out.push(posix.join(c.home, 'Applications', 'LibreOffice.app', 'Contents', 'MacOS', 'soffice'));
  } else {
    for (const dir of (c.env.PATH ?? '').split(':').filter(Boolean)) {
      out.push(posix.join(dir, 'soffice'), posix.join(dir, 'libreoffice'));
    }
    out.push(
      '/usr/bin/soffice',
      '/usr/lib/libreoffice/program/soffice',
      '/usr/lib64/libreoffice/program/soffice',
    );
    for (const name of c
      .listDir('/opt')
      .filter((n) => n.startsWith('libreoffice'))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      out.push(posix.join('/opt', name, 'program', 'soffice'));
    }
  }
  return [...new Set(out)].filter((p) => !isSandboxedInstall(p));
}

/** The soffice binary inside a private copy unpacked into `root` (see install). */
export function privateBinary(
  root: string,
  platform: NodeJS.Platform,
  listDir: (dir: string) => string[],
): string | null {
  if (platform === 'win32') {
    for (const dir of [
      win32.join(root, 'program'),
      win32.join(root, 'LibreOffice', 'program'),
      win32.join(root, 'PFiles64', 'LibreOffice', 'program'),
    ]) {
      if (listDir(dir).some((n) => n.toLowerCase() === 'soffice.com'))
        return win32.join(dir, 'soffice.com');
    }
    return win32.join(root, 'program', 'soffice.com');
  }
  if (platform === 'darwin')
    return posix.join(root, 'LibreOffice.app', 'Contents', 'MacOS', 'soffice');
  const opt = posix.join(root, 'opt');
  const dir = listDir(opt).find((n) => n.startsWith('libreoffice'));
  return dir ? posix.join(opt, dir, 'program', 'soffice') : null;
}
