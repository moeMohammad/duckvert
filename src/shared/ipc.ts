// The single list of IPC channels. Preload and main are both typed from these maps, so a
// channel cannot exist on one side only.
import type { EngineEvent, EngineStatus } from './engines.ts';
import type { FileInfo } from './files.ts';
import type { Category } from './formats.ts';
import type { ErrorCode, Job, JobEvent, JobSpec } from './jobs.ts';
import type { Settings } from './settings.ts';
import type { UpdateStatus } from './update.ts';

export interface InspectResult {
  files: FileInfo[];
  /** Folder expansion stopped at the file limit. */
  truncated: boolean;
}

export interface EnqueueResponse {
  ids: string[];
  rejected: { index: number; code: ErrorCode; message: string }[];
}

/** The file-manager entry ("Convert with Duckvert") on this system. */
export interface IntegrationStatus {
  supported: boolean;
  enabled: boolean;
  /** Plain description: where the entry lives, or why it is not available. */
  detail: string;
}

/** One page of a PDF, for Merge. */
export interface PdfPreview {
  /** How many pages the file has. */
  pages: number;
  /** A `data:image/jpeg` URL. */
  image: string;
}

export interface AboutInfo {
  version: string;
  electron: string;
  chrome: string;
  ffmpeg: string | null;
  /** The contents of licenses.txt, or null if this build has none (development). */
  licences: string | null;
}

export interface IpcInvokeMap {
  'files:inspect': { request: { paths: string[] }; response: InspectResult };
  'files:pick': { request: { multiple: boolean; category?: Category }; response: InspectResult };
  'dialog:pickFolder': { request: undefined; response: string | null };
  /** `page` is 1-based. Null when there is no preview (damaged file, password). Only for files the user added. */
  'pdf:preview': { request: { path: string; page: number }; response: PdfPreview | null };
  'jobs:enqueue': { request: { specs: JobSpec[] }; response: EnqueueResponse };
  'jobs:cancel': { request: { ids: string[] }; response: undefined };
  'jobs:retry': { request: { ids: string[] }; response: { ids: string[] } };
  'jobs:clearFinished': { request: { ids: string[] }; response: undefined };
  'jobs:list': { request: undefined; response: Job[] };
  'settings:get': { request: undefined; response: Settings };
  'settings:set': { request: Partial<Settings>; response: Settings };
  'shell:showInFolder': { request: { path: string }; response: undefined };
  'shell:openPath': { request: { path: string }; response: undefined };
  'engines:status': { request: undefined; response: EngineStatus };
  'engines:libreoffice:install': { request: undefined; response: undefined };
  'engines:libreoffice:cancelInstall': { request: undefined; response: undefined };
  'engines:libreoffice:decline': { request: undefined; response: undefined };
  'engines:libreoffice:remove': { request: undefined; response: EngineStatus };
  'engines:libreoffice:setPath': { request: { path: string | null }; response: EngineStatus };
  /** Pick soffice with a file dialog, then as setPath; null when the dialog is cancelled. */
  'engines:libreoffice:choose': { request: undefined; response: EngineStatus | null };
  /** Open LibreOffice's own download page (a fixed address) in the browser. */
  'engines:libreoffice:openDownloadPage': { request: undefined; response: undefined };
  'integration:status': { request: undefined; response: IntegrationStatus };
  /** Turn the right-click entry on or off; saves the setting and installs or removes it. */
  'integration:set': { request: { enabled: boolean }; response: IntegrationStatus };
  /** The renderer can take files: main sends any it is holding (command line, right-click). */
  'intake:ready': { request: undefined; response: undefined };
  'app:about': { request: undefined; response: AboutInfo };
  'update:status': { request: undefined; response: UpdateStatus };
  'update:check': { request: undefined; response: UpdateStatus };
  /** Download, verify and install the update the last check found; the app then restarts. */
  'update:install': { request: undefined; response: undefined };
  'update:openPage': { request: undefined; response: undefined };
}

export interface IpcEventMap {
  'jobs:event': JobEvent;
  'settings:changed': Settings;
  'engines:event': EngineEvent;
  /** Files from the command line, a second launch or macOS "open-file", for the Convert list. */
  'intake:files': InspectResult;
  'update:event': UpdateStatus;
}

export type InvokeChannel = keyof IpcInvokeMap;
export type EventChannel = keyof IpcEventMap;
export type IpcRequest<C extends InvokeChannel> = IpcInvokeMap[C]['request'];
export type IpcResponse<C extends InvokeChannel> = IpcInvokeMap[C]['response'];

// Records keyed by the channel type make the compiler reject a missing or extra channel.
const invokeChannels: Record<InvokeChannel, true> = {
  'files:inspect': true,
  'files:pick': true,
  'dialog:pickFolder': true,
  'pdf:preview': true,
  'jobs:enqueue': true,
  'jobs:cancel': true,
  'jobs:retry': true,
  'jobs:clearFinished': true,
  'jobs:list': true,
  'settings:get': true,
  'settings:set': true,
  'shell:showInFolder': true,
  'shell:openPath': true,
  'engines:status': true,
  'engines:libreoffice:install': true,
  'engines:libreoffice:cancelInstall': true,
  'engines:libreoffice:decline': true,
  'engines:libreoffice:remove': true,
  'engines:libreoffice:setPath': true,
  'engines:libreoffice:choose': true,
  'engines:libreoffice:openDownloadPage': true,
  'integration:status': true,
  'integration:set': true,
  'intake:ready': true,
  'app:about': true,
  'update:status': true,
  'update:check': true,
  'update:install': true,
  'update:openPage': true,
};
const eventChannels: Record<EventChannel, true> = {
  'jobs:event': true,
  'settings:changed': true,
  'engines:event': true,
  'intake:files': true,
  'update:event': true,
};

export const INVOKE_CHANNELS = Object.keys(invokeChannels) as InvokeChannel[];
export const EVENT_CHANNELS = Object.keys(eventChannels) as EventChannel[];

/** Error carried back to the renderer instead of a thrown exception. */
export interface IpcFailure {
  code: string;
  message: string;
}
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: IpcFailure };

type Camel<S extends string> = S extends `${infer A}:${infer B}`
  ? `${A}${Capitalize<Camel<B>>}`
  : S;

export type InvokeApiName<C extends InvokeChannel> = Camel<C>;
export type EventApiName<E extends EventChannel> = `on${Capitalize<Camel<E>>}`;

export type Api = {
  [C in InvokeChannel as InvokeApiName<C>]: IpcRequest<C> extends undefined
    ? () => Promise<IpcResponse<C>>
    : (request: IpcRequest<C>) => Promise<IpcResponse<C>>;
} & {
  [E in EventChannel as EventApiName<E>]: (
    listener: (payload: IpcEventMap[E]) => void,
  ) => () => void;
} & {
  getPathForFile(file: File): string;
};

function camel(channel: string): string {
  return channel
    .split(':')
    .map((part, i) => (i === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
}

/** `jobs:list` → `jobsList` */
export function invokeApiName(channel: InvokeChannel): string {
  return camel(channel);
}

/** `jobs:event` → `onJobsEvent` */
export function eventApiName(channel: EventChannel): string {
  const c = camel(channel);
  return `on${c.charAt(0).toUpperCase()}${c.slice(1)}`;
}

/** Every name the preload puts on `window.api`. */
export function apiFunctionNames(): string[] {
  return [
    ...INVOKE_CHANNELS.map(invokeApiName),
    ...EVENT_CHANNELS.map(eventApiName),
    'getPathForFile',
  ].sort();
}
