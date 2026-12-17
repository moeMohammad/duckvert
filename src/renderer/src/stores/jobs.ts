// Mirror of main's job list: loaded once, then kept current by jobs:event.
import type { Job, JobEvent } from '../../../shared/jobs.ts';
import { createStore } from '../lib/store.ts';

export type JobsState = ReadonlyMap<string, Job>;

/** Applies events in order to one copy of the state; returns `state` itself if none changed it. */
export function applyJobEvents(state: JobsState, events: readonly JobEvent[]): JobsState {
  let next: Map<string, Job> | null = null;
  const draft = () => {
    next ??= new Map(state);
    return next;
  };
  for (const event of events) {
    const current = next ?? state;
    switch (event.type) {
      case 'added':
        draft().set(event.job.id, event.job);
        break;
      case 'updated': {
        const job = current.get(event.id);
        if (job) draft().set(event.id, { ...job, ...event.patch });
        break;
      }
      case 'removed':
        if (current.has(event.id)) draft().delete(event.id);
        break;
    }
  }
  return next ?? state;
}

export function applyJobEvent(state: JobsState, event: JobEvent): JobsState {
  return applyJobEvents(state, [event]);
}

/**
 * How long events wait to be applied together. Main sends progress at most 10 times a second per
 * job, so 100 ms loses nothing visible, and a 1,000-file batch re-renders 10 times a second
 * instead of 60 (at 16 ms a sidebar click still took over 500 ms on the Linux CI runner).
 */
export const JOB_EVENT_BATCH_MS = 100;

export function createJobsStore(
  schedule: (flush: () => void) => void = (flush) => setTimeout(flush, JOB_EVENT_BATCH_MS),
) {
  const store = createStore<JobsState>(new Map());
  // Starting 1,000 jobs sends thousands of events within a second. Applied one by one, each
  // copied the whole map and woke every listener, and the window stopped answering clicks on a
  // two-core machine (E-CNV-15). A batch costs one copy and one notification.
  let pending: JobEvent[] = [];
  const flush = () => {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    store.set((s) => applyJobEvents(s, batch));
  };
  return {
    ...store,
    load(jobs: readonly Job[]) {
      store.set(new Map(jobs.map((j) => [j.id, j])));
    },
    apply(event: JobEvent) {
      pending.push(event);
      if (pending.length === 1) schedule(flush);
    },
    /** Applies waiting events now. */
    flush,
  };
}

export type JobsStore = ReturnType<typeof createJobsStore>;
