// Exposes window.api: one function per channel in src/shared/ipc.ts, plus getPathForFile.
// Nothing else from Electron reaches the page.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  EVENT_CHANNELS,
  eventApiName,
  INVOKE_CHANNELS,
  type IpcResult,
  invokeApiName,
} from '../shared/ipc.ts';

const api: Record<string, unknown> = {};

for (const channel of INVOKE_CHANNELS) {
  api[invokeApiName(channel)] = async (request?: unknown) => {
    const result = (await ipcRenderer.invoke(channel, request)) as IpcResult<unknown>;
    if (result.ok) return result.value;
    const error = new Error(result.error.message);
    error.name = result.error.code;
    throw error;
  };
}

for (const channel of EVENT_CHANNELS) {
  api[eventApiName(channel)] = (listener: (payload: unknown) => void) => {
    const wrapped = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  };
}

api.getPathForFile = (file: File) => webUtils.getPathForFile(file);

contextBridge.exposeInMainWorld('api', api);
