// What the Convert and Compress screens share: starting a batch, the list of files that cannot be
// read, and the buttons under the list. Each screen decides what its buttons do.
import { useEffect, useRef } from 'react';
import type { FileInfo } from '../../../shared/files.ts';
import { FINISHED_STATUSES, type Job, type JobSpec } from '../../../shared/jobs.ts';
import { announce } from '../lib/announce.ts';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import type { createFilesStore, FileRow } from '../stores/files.ts';
import type { JobsState } from '../stores/jobs.ts';
import { Icon } from './icons.tsx';

type FilesStore = ReturnType<typeof createFilesStore>;

/** The jobs of these rows, split into those still going and those that have ended. */
export function jobsOf(rows: readonly FileRow[], jobMap: JobsState) {
  const all = rows.flatMap((r) => (r.jobId && jobMap.get(r.jobId)) || []);
  const ended = (j: Job) => FINISHED_STATUSES.includes(j.status);
  return { active: all.filter((j) => !ended(j)), finished: all.filter(ended) };
}

/**
 * Queues one job per row (`specs` in the same order) and points the rows at their jobs. Returns
 * the messages of refused rows by row id. `onQueued` runs before the rows change, so nothing can
 * see a job finish that the caller has not noted yet.
 */
export async function enqueueRows(
  store: FilesStore,
  rows: readonly FileRow[],
  specs: JobSpec[],
  onQueued: (jobId: string) => void,
): Promise<Record<string, string>> {
  const res = await api.jobsEnqueue({ specs });
  const rejected = new Map(res.rejected.map((x) => [x.index, x.message]));
  const patches = new Map<string, { jobId: string }>();
  const errors: Record<string, string> = {};
  let k = 0;
  rows.forEach((r, i) => {
    const message = rejected.get(i);
    if (message !== undefined) {
      errors[r.id] = message;
      return;
    }
    const id = res.ids[k++];
    if (!id) return;
    onQueued(id);
    patches.set(r.id, { jobId: id });
  });
  store.updateMany(patches);
  return errors;
}

/**
 * Announces the result when a batch finishes. Returns a function that notes a job as part of the
 * batch: call it when the job is queued, not when it is seen running. Updates arrive in batches,
 * so a quick job can go straight from unknown to done.
 */
export function useAnnounceFinished(
  rows: readonly FileRow[],
  jobMap: JobsState,
): (jobId: string) => void {
  const unannounced = useRef(new Set<string>());
  useEffect(() => {
    const { active, finished } = jobsOf(rows, jobMap);
    for (const j of active) unannounced.current.add(j.id);
    if (unannounced.current.size === 0) return;
    const waiting = rows.some((r) => {
      if (!r.jobId || !unannounced.current.has(r.jobId)) return false;
      const job = jobMap.get(r.jobId);
      return job === undefined || !FINISHED_STATUSES.includes(job.status);
    });
    if (waiting) return;
    unannounced.current.clear();
    const done = finished.filter((j) => j.status === 'done').length;
    const failed = finished.filter((j) => j.status === 'failed').length;
    announce(UI.announceDone(done, failed));
  }, [rows, jobMap]);
  const note = useRef((jobId: string) => {
    unannounced.current.add(jobId);
  });
  return note.current;
}

/** Runs a row's job again and points the row at the new one. */
export async function retryRow(
  store: FilesStore,
  row: FileRow,
  job: Job,
  onQueued: (jobId: string) => void,
): Promise<void> {
  const id = (await api.jobsRetry({ ids: [job.id] })).ids[0];
  if (!id) return;
  onQueued(id);
  store.update(row.id, { jobId: id });
}

/** Removes the rows whose job is done, and those jobs. Failed ones stay, with Details and Retry. */
export function clearDone(store: FilesStore, finished: readonly Job[]): void {
  const done = new Set(finished.filter((j) => j.status === 'done').map((j) => j.id));
  store.removeWhere((r) => r.jobId !== null && done.has(r.jobId));
  void api.jobsClearFinished({ ids: [...done] });
}

export function UnsupportedFiles({
  files,
  label,
  onDismiss,
}: {
  files: readonly FileInfo[];
  label: string;
  onDismiss(): void;
}) {
  if (files.length === 0) return null;
  return (
    <details className="unsupported" open>
      <summary>
        {UI.unsupportedTitle} ({files.length})
      </summary>
      <ul aria-label={label}>
        {files.map((f) => (
          <li key={f.path}>
            <span className="file-name">{f.name}</span> — <span className="muted">{f.reason}</span>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onDismiss}>
        {UI.close}
      </button>
    </details>
  );
}

export function BatchActions({
  rows,
  active,
  finished,
  canStart,
  onStart,
  onCancelAll,
  onClearFinished,
  onClearList,
}: {
  rows: readonly FileRow[];
  active: readonly Job[];
  finished: readonly Job[];
  canStart: boolean;
  onStart(): void;
  onCancelAll(): void;
  onClearFinished(): void;
  onClearList(): void;
}) {
  return (
    <div className="actions">
      <button type="button" className="primary" disabled={!canStart} onClick={onStart}>
        <Icon name="play" /> {UI.start}
      </button>
      <button type="button" disabled={active.length === 0} onClick={onCancelAll}>
        {UI.cancelAll}
      </button>
      <button type="button" disabled={finished.length === 0} onClick={onClearFinished}>
        {UI.clearFinished}
      </button>
      <button type="button" disabled={rows.length === 0 || active.length > 0} onClick={onClearList}>
        {UI.clearList}
      </button>
    </div>
  );
}
