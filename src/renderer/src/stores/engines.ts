// LibreOffice dialog and engine status, driven by engines:event.
import type { EngineEvent, EngineStatus, InstallProgress } from '../../../shared/engines.ts';
import { createStore } from '../lib/store.ts';

export interface EnginesState {
  status: EngineStatus | null;
  dialog: 'closed' | 'needed' | 'installing' | 'failed' | 'installed';
  download: { version: string; size: number; host: string } | null;
  progress: InstallProgress | null;
  error: { reason: string; message: string } | null;
}

export function applyEngineEvent(state: EnginesState, event: EngineEvent): EnginesState {
  switch (event.type) {
    case 'needed':
      return {
        ...state,
        dialog: state.dialog === 'installing' ? 'installing' : 'needed',
        download: event.download,
        error: null,
      };
    case 'install-progress':
      return {
        ...state,
        dialog: state.dialog === 'closed' ? 'closed' : 'installing',
        progress: event.progress,
      };
    case 'installed':
      return {
        ...state,
        status: event.status,
        dialog: state.dialog === 'closed' ? 'closed' : 'installed',
        progress: null,
        error: null,
      };
    case 'install-failed':
      return {
        ...state,
        progress: null,
        dialog:
          state.dialog === 'closed' ? 'closed' : event.reason === 'cancelled' ? 'needed' : 'failed',
        error:
          event.reason === 'cancelled' ? null : { reason: event.reason, message: event.message },
      };
  }
}

export function createEnginesStore() {
  const store = createStore<EnginesState>({
    status: null,
    dialog: 'closed',
    download: null,
    progress: null,
    error: null,
  });
  return {
    ...store,
    apply(event: EngineEvent) {
      store.set((s) => applyEngineEvent(s, event));
    },
  };
}
