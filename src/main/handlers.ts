// Maps each IPC channel to the service that answers it. Services are passed in, so tests can
// build the full handler table without Electron.
import { resolve } from 'node:path';
import type { EngineStatus } from '../shared/engines.ts';
import type { Category } from '../shared/formats.ts';
import type { InspectResult, IpcEventMap } from '../shared/ipc.ts';
import type { Settings } from '../shared/settings.ts';
import { type Handlers, IpcRefusal } from './ipc.ts';
import type { Queue } from './queue/queue.ts';

export interface HandlerDeps {
  queue: Pick<Queue, 'enqueue' | 'cancel' | 'retry' | 'clearFinished' | 'list' | 'knownPaths'>;
  inspect(paths: string[]): Promise<InspectResult>;
  dialogs: {
    pickFiles(options: { multiple: boolean; category?: Category }): Promise<string[]>;
    pickFolder(): Promise<string | null>;
  };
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
  broadcast<E extends keyof IpcEventMap>(channel: E, payload: IpcEventMap[E]): void;
}

export function createHandlers(deps: HandlerDeps): Handlers {
  // Paths the user gave us (dropped, picked, passed on the command line). shell:* may open these
  // and job outputs, nothing else.
  const received = new Set<string>();
  const remember = (result: InspectResult) => {
    for (const f of result.files) received.add(resolve(f.path));
    return result;
  };
  const known = (path: string): boolean => {
    const p = resolve(path);
    if (received.has(p)) return true;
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
    'jobs:enqueue': ({ specs }) => deps.queue.enqueue(specs),
    'jobs:cancel': ({ ids }) => {
      deps.queue.cancel(ids);
      return undefined;
    },
    'jobs:retry': async ({ ids }) => ({ ids: await deps.queue.retry(ids) }),
    'jobs:clearFinished': () => {
      deps.queue.clearFinished();
      return undefined;
    },
    'jobs:list': () => deps.queue.list(),
    'settings:get': () => deps.settings.get(),
    'settings:set': async (patch) => {
      const r = await deps.settings.set(patch);
      if (!r.ok) throw new IpcRefusal('invalid-settings', r.error);
      deps.broadcast('settings:changed', r.value);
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
  };
}
