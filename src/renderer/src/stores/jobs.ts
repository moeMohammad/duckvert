// Mirror of main's job list: loaded once, then kept current by jobs:event.
import type { Job, JobEvent } from '../../../shared/jobs.ts';
import { createStore } from '../lib/store.ts';

export type JobsState = ReadonlyMap<string, Job>;

export function applyJobEvent(state: JobsState, event: JobEvent): JobsState {
  const next = new Map(state);
  switch (event.type) {
    case 'added':
      next.set(event.job.id, event.job);
      return next;
    case 'updated': {
      const job = next.get(event.id);
      if (!job) return state;
      next.set(event.id, { ...job, ...event.patch });
      return next;
    }
    case 'removed':
      if (!next.has(event.id)) return state;
      next.delete(event.id);
      return next;
  }
}

export function createJobsStore() {
  const store = createStore<JobsState>(new Map());
  return {
    ...store,
    load(jobs: readonly Job[]) {
      store.set(new Map(jobs.map((j) => [j.id, j])));
    },
    apply(event: JobEvent) {
      store.set((s) => applyJobEvent(s, event));
    },
  };
}

export type JobsStore = ReturnType<typeof createJobsStore>;
