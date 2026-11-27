import { defaultSettings, type Settings } from '../../../shared/settings.ts';
import { createStore } from '../lib/store.ts';

export function createSettingsStore() {
  return createStore<Settings>(defaultSettings());
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
