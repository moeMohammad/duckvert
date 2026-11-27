// The LibreOffice manager: finds it, asks for it, installs it, removes it. Main wires it to the
// queue (jobs that need it wait) and to engines:* IPC.
import { existsSync, statSync } from 'node:fs';
import type {
  EngineEvent,
  EngineStatus,
  InstallProgress,
  LibreOfficeStatus,
} from '../../../shared/engines.ts';
import { IpcRefusal } from '../../ipc.ts';
import type { PinnedDownload } from '../lock.ts';
import type { InstallError } from './install.ts';
import type { Locator } from './locate.ts';
import { ensureOfflineProfile } from './profile.ts';

export interface ManagerDeps {
  locator: Locator;
  installer: {
    install(
      onProgress: (p: InstallProgress) => void,
      signal: AbortSignal,
    ): Promise<{ path: string; version: string }>;
    remove(): Promise<void>;
    paths: { final: string; root: string };
  } | null;
  pinned: PinnedDownload | null;
  profileDir: string;
  emit(event: EngineEvent): void;
  ffmpeg: { path: string; version(): Promise<string | null> };
  settings: { customPath(): string | null; setCustomPath(path: string | null): Promise<void> };
  probe(path: string): Promise<string | null>;
  /** Queue hooks. */
  onInstalled(): void;
  onDeclined(): void;
  officeBusy(): boolean;
  log?: { info(m: string, d?: unknown): void; warn(m: string, d?: unknown): void };
}

export function createLibreOfficeManager(d: ManagerDeps) {
  let installing: AbortController | null = null;

  const downloadInfo = () =>
    d.pinned
      ? { version: d.pinned.version, size: d.pinned.size, host: new URL(d.pinned.url).hostname }
      : null;

  const loStatus = async (): Promise<LibreOfficeStatus> => {
    const found = await d.locator.locate();
    return {
      state: installing ? 'installing' : found ? 'found' : 'missing',
      path: found?.path ?? null,
      version: found?.version ?? null,
      source: found?.source ?? null,
      privateInstalled: d.installer !== null && existsSync(d.installer.paths.final),
      download: downloadInfo(),
    };
  };

  const status = async (): Promise<EngineStatus> => ({
    ffmpeg: { path: d.ffmpeg.path, version: await d.ffmpeg.version() },
    libreoffice: await loStatus(),
  });

  return {
    status,
    async available() {
      const found = await d.locator.locate();
      if (!found) return null;
      await ensureOfflineProfile(d.profileDir);
      return { soffice: found.path, profileDir: d.profileDir };
    },
    requestInstall() {
      d.emit({ type: 'needed', download: downloadInfo() });
    },
    install(): void {
      if (installing) return;
      if (!d.installer) {
        d.emit({
          type: 'install-failed',
          reason: 'unavailable',
          message:
            'No LibreOffice download is available for this system. Install LibreOffice yourself and choose it.',
        });
        return;
      }
      const controller = new AbortController();
      installing = controller;
      d.installer
        .install((progress) => d.emit({ type: 'install-progress', progress }), controller.signal)
        .then(async () => {
          installing = null;
          d.locator.clear();
          d.log?.info('LibreOffice installed');
          d.emit({ type: 'installed', status: await status() });
          d.onInstalled();
        })
        .catch((err: InstallError) => {
          installing = null;
          d.log?.warn('LibreOffice install failed', err);
          d.emit({ type: 'install-failed', reason: err.reason ?? 'failed', message: err.message });
        });
    },
    cancelInstall() {
      installing?.abort();
    },
    decline() {
      d.onDeclined();
    },
    async remove(): Promise<EngineStatus> {
      if (d.officeBusy())
        throw new IpcRefusal(
          'busy',
          'LibreOffice is in use by a conversion. Try again when it has finished.',
        );
      if (installing) throw new IpcRefusal('busy', 'LibreOffice is being installed.');
      await d.installer?.remove();
      d.locator.clear();
      return status();
    },
    async setPath(path: string | null): Promise<EngineStatus> {
      if (path !== null) {
        let isFile = false;
        try {
          isFile = statSync(path).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) throw new IpcRefusal('not-found', 'That file does not exist.');
        const version = await d.probe(path);
        if (!version)
          throw new IpcRefusal('not-libreoffice', 'That program did not answer like LibreOffice.');
      }
      await d.settings.setCustomPath(path);
      d.locator.clear();
      const s = await status();
      if (s.libreoffice.state === 'found') d.onInstalled();
      return s;
    },
  };
}

export type LibreOfficeManager = ReturnType<typeof createLibreOfficeManager>;
