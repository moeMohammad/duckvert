// Maps each IPC channel to the service that answers it. Services are passed in, so tests can
// build the full handler table without Electron.
import { resolve } from 'node:path';
import type { EngineStatus } from '../shared/engines.ts';
import type { Category } from '../shared/formats.ts';
import type { AboutInfo, InspectResult, IntegrationStatus, PdfPreview } from '../shared/ipc.ts';
import type { Settings } from '../shared/settings.ts';
import type { UpdateStatus } from '../shared/update.ts';
import { type Handlers, IpcRefusal } from './ipc.ts';
import type { Queue } from './queue/queue.ts';

export interface HandlerDeps {
  queue: Pick<Queue, 'enqueue' | 'cancel' | 'retry' | 'clearFinished' | 'list' | 'knownPaths'>;
  inspect(paths: string[]): Promise<InspectResult>;
  dialogs: {
    pickFiles(options: { multiple: boolean; category?: Category }): Promise<string[]>;
    pickFolder(): Promise<string | null>;
  };
  previews: { get(path: string, page: number): Promise<PdfPreview | null> };
  settings: {
    get(): Settings;
    set(patch: unknown): Promise<{ ok: true; value: Settings } | { ok: false; error: string }>;
  };
  shell: {
    showInFolder(path: string): void;
    openPath(path: string): Promise<string>;
    openLibreOfficeDownloadPage(): Promise<void>;
  };
  engines: {
    status(): Promise<EngineStatus>;
    install(): void;
    cancelInstall(): void;
    decline(): void;
    remove(): Promise<EngineStatus>;
    setPath(path: string | null): Promise<EngineStatus>;
    pickProgram(): Promise<string | null>;
  };
  integration: {
    status(): Promise<IntegrationStatus>;
    set(enabled: boolean): Promise<IntegrationStatus>;
  };
  intake: { ready(): void };
  about(): Promise<AboutInfo>;
  updates: {
    status(): UpdateStatus;
    check(): Promise<UpdateStatus>;
    /** Throws a message for the user when it cannot start (conversions running, nothing to install). */
    install(): Promise<void>;
    openPage(): Promise<void>;
  };
  /** Paths the user gave the app; shared with intake, which adds to it too. */
  received: ReceivedPaths;
}

export interface ReceivedPaths {
  add(result: InspectResult): InspectResult;
  has(path: string): boolean;
}

/** Paths the user gave us (dropped, picked, passed on the command line or right-click). */
export function createReceivedPaths(): ReceivedPaths {
  const received = new Set<string>();
  return {
    add(result) {
      for (const f of result.files) received.add(resolve(f.path));
      return result;
    },
    has: (path) => received.has(resolve(path)),
  };
}

export function createHandlers(deps: HandlerDeps): Handlers {
  // shell:* and pdf:preview may open paths the user gave us and job outputs, nothing else.
  const remember = (result: InspectResult) => deps.received.add(result);
  const known = (path: string): boolean => {
    const p = resolve(path);
    if (deps.received.has(p)) return true;
    for (const k of deps.queue.knownPaths()) if (resolve(k) === p) return true;
    return false;
  };
  const requireKnown = (path: string) => {
    if (!known(path))
      throw new IpcRefusal('forbidden', 'The app can only open files it was given or produced.');
  };

  return {
    'files:inspect': async ({ paths }) => remember(await deps.inspect(paths)),
    'files:pick': async (req) => {
      const paths = await deps.dialogs.pickFiles(req);
      if (paths.length === 0) return { files: [], truncated: false };
      return remember(await deps.inspect(paths));
    },
    'dialog:pickFolder': () => deps.dialogs.pickFolder(),
    'pdf:preview': ({ path, page }) => {
      requireKnown(path);
      return deps.previews.get(path, page);
    },
    'jobs:enqueue': ({ specs }) => deps.queue.enqueue(specs),
    'jobs:cancel': ({ ids }) => {
      deps.queue.cancel(ids);
      return undefined;
    },
    'jobs:retry': async ({ ids }) => ({ ids: await deps.queue.retry(ids) }),
    'jobs:clearFinished': ({ ids }) => {
      deps.queue.clearFinished(ids);
      return undefined;
    },
    'jobs:list': () => deps.queue.list(),
    'settings:get': () => deps.settings.get(),
    'settings:set': async (patch) => {
      const r = await deps.settings.set(patch);
      if (!r.ok) throw new IpcRefusal('invalid-settings', r.error);
      return r.value;
    },
    'shell:showInFolder': ({ path }) => {
      requireKnown(path);
      deps.shell.showInFolder(path);
      return undefined;
    },
    'shell:openPath': async ({ path }) => {
      requireKnown(path);
      const error = await deps.shell.openPath(path);
      if (error) throw new IpcRefusal('open-failed', error);
      return undefined;
    },
    'engines:status': () => deps.engines.status(),
    'engines:libreoffice:install': () => {
      deps.engines.install();
      return undefined;
    },
    'engines:libreoffice:cancelInstall': () => {
      deps.engines.cancelInstall();
      return undefined;
    },
    'engines:libreoffice:decline': () => {
      deps.engines.decline();
      return undefined;
    },
    'engines:libreoffice:remove': () => deps.engines.remove(),
    'engines:libreoffice:setPath': ({ path }) => deps.engines.setPath(path),
    'engines:libreoffice:choose': async () => {
      const path = await deps.engines.pickProgram();
      return path === null ? null : deps.engines.setPath(path);
    },
    'engines:libreoffice:openDownloadPage': async () => {
      await deps.shell.openLibreOfficeDownloadPage();
      return undefined;
    },
    'integration:status': () => deps.integration.status(),
    'integration:set': ({ enabled }) => deps.integration.set(enabled),
    'intake:ready': () => {
      deps.intake.ready();
      return undefined;
    },
    'app:about': () => deps.about(),
    'update:status': () => deps.updates.status(),
    'update:check': () => deps.updates.check(),
    'update:install': async () => {
      try {
        await deps.updates.install();
      } catch (err) {
        throw new IpcRefusal('update-failed', err instanceof Error ? err.message : String(err));
      }
      return undefined;
    },
    'update:openPage': async () => {
      await deps.updates.openPage();
      return undefined;
    },
  };
}
