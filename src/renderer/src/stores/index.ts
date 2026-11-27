// The app's stores, created once and kept current from main.
import { api } from '../lib/api.ts';
import { createEnginesStore } from './engines.ts';
import { createFilesStore } from './files.ts';
import { createJobsStore } from './jobs.ts';
import { createSettingsStore } from './settings.ts';

export const files = createFilesStore();
/** The Compress screen keeps its own list. */
export const compressFiles = createFilesStore();
export const jobs = createJobsStore();
export const settings = createSettingsStore();
export const engines = createEnginesStore();

let started = false;

/** Load the current state from main and follow its events. Safe to call again after a reload. */
export async function connect(): Promise<void> {
  if (started) return;
  started = true;
  api.onJobsEvent((e) => jobs.apply(e));
  api.onSettingsChanged((s) => settings.set(s));
  api.onEnginesEvent((e) => engines.apply(e));
  void api.enginesStatus().then((status) => engines.set((s) => ({ ...s, status })));
  const [list, s] = await Promise.all([api.jobsList(), api.settingsGet()]);
  jobs.load(list);
  files.adoptJobs(list, 'convert');
  compressFiles.adoptJobs(list, 'compress');
  settings.set(s);
}
