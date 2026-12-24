// Windows: an administrative install of the MSI only unpacks files (no elevation, no registry).
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { run } from '../../../converters/lib/spawn.ts';

export function msiexecPath(env: Record<string, string | undefined>): string {
  return win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'msiexec.exe');
}

export function msiArgs(msi: string, target: string): string[] {
  return ['/a', msi, '/qn', `TARGETDIR=${target}`];
}

export async function extractWindows(
  msi: string,
  target: string,
  signal: AbortSignal,
): Promise<void> {
  await run(msiexecPath(process.env), msiArgs(msi, target), { signal, timeoutMs: 15 * 60_000 });
}

/** The admin-install layout has varied between releases; accept either. */
export function windowsBinary(
  root: string,
  exists: (p: string) => boolean = existsSync,
): string | null {
  for (const p of [
    join(root, 'program', 'soffice.com'),
    join(root, 'LibreOffice', 'program', 'soffice.com'),
    join(root, 'PFiles64', 'LibreOffice', 'program', 'soffice.com'),
  ]) {
    if (exists(p)) return p;
  }
  return null;
}

export function regQueryArgs(): string[] {
  return ['query', 'HKLM\\SOFTWARE\\LibreOffice\\UNO\\InstallPath', '/ve'];
}

export function parseRegQuery(stdout: string): string | null {
  const m = /REG_SZ\s+(.+?)\s*$/m.exec(stdout);
  return m?.[1] ?? null;
}

export async function registryInstallPath(): Promise<string | null> {
  try {
    const reg = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    const r = await run(reg, regQueryArgs(), { captureStdout: true, timeoutMs: 5000 });
    return parseRegQuery(r.stdout);
  } catch {
    return null;
  }
}
