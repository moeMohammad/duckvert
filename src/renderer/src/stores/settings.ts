import { defaultSettings, type Settings } from '../../../shared/settings.ts';
import { createStore } from '../lib/store.ts';

export function createSettingsStore() {
  return createStore<Settings>(defaultSettings());
}

/** Where outputs go unless the user chose a folder for the batch; null: next to the source. */
export function defaultOutputDir(s: Settings): string | null {
  return s.output.mode === 'folder' ? s.output.folder : null;
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
