// IPC handler registration. Every request is validated before its handler runs, and every
// response travels as an IpcResult so a failing handler never leaves the renderer guessing.
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  INVOKE_CHANNELS,
  type InvokeChannel,
  type IpcRequest,
  type IpcResponse,
  type IpcResult,
} from '../shared/ipc.ts';
import { ConvertError } from '../shared/jobs.ts';
import { validateRequest } from '../shared/validate.ts';
import type { Logger } from './log.ts';

export type Handlers = {
  [C in InvokeChannel]: (request: IpcRequest<C>) => Promise<IpcResponse<C>> | IpcResponse<C>;
};

export class IpcRefusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type Dispatch = (
  channel: string,
  payload: unknown,
  trusted: boolean,
) => Promise<IpcResult<unknown>>;

export function createDispatcher(
  handlers: Handlers,
  log: Pick<Logger, 'warn' | 'error'>,
): Dispatch {
  return async (channel, payload, trusted) => {
    if (!trusted) {
      log.warn(`IPC refused from untrusted frame: ${channel}`);
      return { ok: false, error: { code: 'forbidden', message: 'Request refused.' } };
    }
    if (!(INVOKE_CHANNELS as string[]).includes(channel)) {
      return {
        ok: false,
        error: { code: 'unknown-channel', message: `Unknown channel ${channel}` },
      };
    }
    const c = channel as InvokeChannel;
    const checked = validateRequest(c, payload);
    if (!checked.ok) {
      log.warn(`IPC invalid payload on ${channel}: ${checked.error}`);
      return { ok: false, error: { code: 'invalid-payload', message: checked.error } };
    }
    try {
      const handler = handlers[c] as (req: unknown) => unknown;
      const value = await handler(checked.value);
      return { ok: true, value };
    } catch (err) {
      if (err instanceof IpcRefusal || err instanceof ConvertError) {
        return { ok: false, error: { code: err.code, message: err.message } };
      }
      log.error(`IPC handler failed on ${channel}`, err);
      return {
        ok: false,
        error: { code: 'internal', message: 'Something went wrong in the app.' },
      };
    }
  };
}

export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  dispatch: Dispatch,
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
): void {
  for (const channel of INVOKE_CHANNELS) {
    ipcMain.handle(channel, (event, payload: unknown) =>
      dispatch(channel, payload, isTrusted(event)),
    );
  }
}
