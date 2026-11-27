// Downloads, verifies, unpacks and tests a private LibreOffice in the app's data folder. The
// versioned folder appears only after the self-test passes; on failure or cancel nothing of
// the attempt is left (a partly downloaded file survives only a dropped connection, for resume).
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../../../converters/lib/spawn.ts';
import { sofficeConvertArgs } from '../../../shared/soffice.ts';
import type { PinnedDownload } from '../lock.ts';
import { privateBinary } from './candidates.ts';
import { DownloadError, download } from './download.ts';
import { probeVersion } from './locate.ts';
import { extractLinux, LINUX_PACKAGE_HINT } from './platform-linux.ts';
import { extractMac } from './platform-mac.ts';
import { extractWindows, windowsBinary } from './platform-win.ts';

export type InstallPhase = 'download' | 'verify' | 'extract' | 'test';
export interface InstallProgress {
  phase: InstallPhase;
  fraction: number | null;
}

export class InstallError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = 'InstallError';
    this.reason = reason;
  }
}

export interface InstallDeps {
  pinned: PinnedDownload;
  userData: string;
  platform: NodeJS.Platform;
  fetch?: typeof fetch;
  /** Replaced in tests. */
  extract?(archive: string, target: string, work: string, signal: AbortSignal): Promise<void>;
  binaryIn?(root: string): string | null;
  selfTest?(binary: string, work: string, signal: AbortSignal): Promise<string>;
  stallMs?: number;
}

export function paths(userData: string, pinned: PinnedDownload) {
  const engines = join(userData, 'engines');
  return {
    downloads: join(engines, 'downloads'),
    archive: join(engines, 'downloads', pinned.fileName),
    root: join(engines, 'libreoffice'),
    tmp: join(engines, 'libreoffice', `${pinned.version}.tmp`),
    final: join(engines, 'libreoffice', pinned.version),
    work: join(engines, 'work'),
  };
}

export function syncList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function defaultBinaryIn(platform: NodeJS.Platform) {
  return (root: string): string | null =>
    platform === 'win32' ? windowsBinary(root) : privateBinary(root, platform, syncList);
}

/** `--version`, then a one-line text file to PDF with a throw-away profile. */
export async function defaultSelfTest(
  binary: string,
  work: string,
  signal: AbortSignal,
  platform: NodeJS.Platform,
): Promise<string> {
  const version = await probeVersion(binary);
  if (!version) throw new InstallError('self-test', 'The installed LibreOffice does not start.');
  const dir = join(work, 'selftest');
  await mkdir(dir, { recursive: true });
  const txt = join(dir, 'duckvert-test.txt');
  await writeFile(txt, 'Duckvert self-test\n');
  await run(
    binary,
    sofficeConvertArgs({
      profileDir: join(dir, 'profile'),
      filter: 'pdf',
      outDir: dir,
      input: txt,
      platform,
    }),
    { signal, timeoutMs: 180_000 },
  );
  if (!existsSync(join(dir, 'duckvert-test.pdf')))
    throw new InstallError('self-test', 'The installed LibreOffice could not convert a test file.');
  return version;
}

export function createInstaller(d: InstallDeps) {
  let current: Promise<{ path: string; version: string }> | null = null;
  const p = paths(d.userData, d.pinned);
  const extract =
    d.extract ??
    ((archive: string, target: string, work: string, signal: AbortSignal) => {
      if (d.platform === 'win32') return extractWindows(archive, target, signal);
      if (d.platform === 'darwin') return extractMac(archive, target, work, signal);
      return extractLinux(archive, target, work, signal);
    });
  const binaryIn = d.binaryIn ?? defaultBinaryIn(d.platform);
  const selfTest =
    d.selfTest ??
    ((bin: string, work: string, signal: AbortSignal) =>
      defaultSelfTest(bin, work, signal, d.platform));

  const attempt = async (onProgress: (p: InstallProgress) => void, signal: AbortSignal) => {
    await mkdir(p.downloads, { recursive: true });
    await mkdir(p.root, { recursive: true });
    try {
      onProgress({ phase: 'download', fraction: 0 });
      if (!existsSync(p.archive)) {
        await download({
          url: d.pinned.url,
          dest: p.archive,
          size: d.pinned.size,
          sha256: d.pinned.sha256,
          signal,
          onProgress: (f) => onProgress({ phase: 'download', fraction: f }),
          ...(d.fetch ? { fetch: d.fetch } : {}),
          ...(d.stallMs ? { stallMs: d.stallMs } : {}),
        });
      }
      onProgress({ phase: 'verify', fraction: null });
      if (signal.aborted) throw new DownloadError('cancelled', 'The installation was cancelled.');
      onProgress({ phase: 'extract', fraction: null });
      await rm(p.tmp, { recursive: true, force: true });
      await rm(p.work, { recursive: true, force: true });
      await extract(p.archive, p.tmp, p.work, signal);
      if (signal.aborted) throw new DownloadError('cancelled', 'The installation was cancelled.');
      onProgress({ phase: 'test', fraction: null });
      const binary = binaryIn(p.tmp);
      if (!binary || !existsSync(binary))
        throw new InstallError(
          'layout',
          'The LibreOffice package did not contain the expected program.',
        );
      let version: string;
      try {
        version = await selfTest(binary, p.work, signal);
      } catch (err) {
        if (signal.aborted) throw err;
        const hint = d.platform === 'linux' ? ` ${LINUX_PACKAGE_HINT}` : '';
        throw new InstallError('self-test', `${(err as Error).message}${hint}`);
      }
      await rm(p.final, { recursive: true, force: true });
      await rename(p.tmp, p.final);
      await rm(p.archive, { force: true });
      await rm(p.work, { recursive: true, force: true });
      const finalBinary = binaryIn(p.final);
      if (!finalBinary) throw new InstallError('layout', 'The installed program went missing.');
      return { path: finalBinary, version };
    } catch (err) {
      await rm(p.tmp, { recursive: true, force: true }).catch(() => {});
      await rm(p.work, { recursive: true, force: true }).catch(() => {});
      const keepForResume =
        err instanceof DownloadError && (err.reason === 'network' || err.reason === 'stalled');
      if (!keepForResume) await rm(`${p.archive}.part`, { force: true }).catch(() => {});
      if (signal.aborted || (err instanceof DownloadError && err.reason === 'cancelled')) {
        // Cancel leaves nothing: not the partial download and not a finished one either.
        await rm(p.archive, { force: true }).catch(() => {});
        await rm(`${p.archive}.part`, { force: true }).catch(() => {});
        throw new InstallError('cancelled', 'The installation was cancelled.');
      }
      if (err instanceof DownloadError) throw new InstallError(err.reason, err.message);
      if (err instanceof InstallError) throw err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOSPC')
        throw new InstallError(
          'disk-full',
          'There is not enough free disk space to install LibreOffice.',
        );
      throw new InstallError('failed', `Installing LibreOffice failed: ${(err as Error).message}`);
    }
  };

  return {
    /** One install at a time: a second request joins the first. */
    install(onProgress: (p: InstallProgress) => void, signal: AbortSignal) {
      current ??= attempt(onProgress, signal).finally(() => {
        current = null;
      });
      return current;
    },
    async remove(): Promise<void> {
      await rm(p.root, { recursive: true, force: true });
    },
    paths: p,
  };
}
