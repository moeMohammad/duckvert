// The single list of IPC channels. Preload and main are both typed from these maps, so a
// channel cannot exist on one side only.
import type { Job, JobEvent } from './jobs.ts';

export interface IpcInvokeMap {
  'jobs:list': { request: undefined; response: Job[] };
}

export interface IpcEventMap {
  'jobs:event': JobEvent;
}

export type InvokeChannel = keyof IpcInvokeMap;
export type EventChannel = keyof IpcEventMap;
export type IpcRequest<C extends InvokeChannel> = IpcInvokeMap[C]['request'];
export type IpcResponse<C extends InvokeChannel> = IpcInvokeMap[C]['response'];

// Records keyed by the channel type make the compiler reject a missing or extra channel.
const invokeChannels: Record<InvokeChannel, true> = {
  'jobs:list': true,
};
const eventChannels: Record<EventChannel, true> = {
  'jobs:event': true,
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
