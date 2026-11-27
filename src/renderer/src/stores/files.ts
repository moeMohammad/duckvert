// Rows on the Convert screen. A row is a file before Start and points at a job after.
import type { FileInfo } from '../../../shared/files.ts';
import { FORMATS } from '../../../shared/formats.ts';
import type { Job } from '../../../shared/jobs.ts';
import type { OptionValues } from '../../../shared/options.ts';
import { createStore } from '../lib/store.ts';

export interface FileRow {
  id: string;
  file: FileInfo;
  target: string | null;
  options: OptionValues;
  jobId: string | null;
}

export interface FilesState {
  rows: FileRow[];
  unsupported: FileInfo[];
  truncated: boolean;
}

let nextId = 1;

export function createFilesStore() {
  const store = createStore<FilesState>({ rows: [], unsupported: [], truncated: false });
  return {
    ...store,
    add(files: readonly FileInfo[], truncated = false) {
      store.set((s) => {
        const known = new Set(s.rows.map((r) => r.file.path));
        const knownBad = new Set(s.unsupported.map((f) => f.path));
        const rows = [...s.rows];
        const unsupported = [...s.unsupported];
        for (const f of files) {
          if (f.format === null) {
            if (!knownBad.has(f.path)) unsupported.push(f);
            knownBad.add(f.path);
          } else if (!known.has(f.path)) {
            rows.push({ id: `r${nextId++}`, file: f, target: null, options: {}, jobId: null });
            known.add(f.path);
          }
        }
        return { rows, unsupported, truncated: s.truncated || truncated };
      });
    },
    /** After a reload: give every job of this kind that no row points at a row again. */
    adoptJobs(jobs: readonly Job[], op: 'convert' | 'compress' = 'convert') {
      store.set((s) => {
        const linked = new Set(s.rows.map((r) => r.jobId));
        const rows = [...s.rows];
        for (const job of jobs) {
          const input = job.spec.inputs[0];
          if (job.spec.op !== op || linked.has(job.id) || !input) continue;
          const name = input.path.split(/[\\/]/).pop() ?? input.path;
          rows.push({
            id: `r${nextId++}`,
            file: {
              path: input.path,
              name,
              bytes: job.inputBytes,
              format: input.format,
              category: FORMATS[input.format]?.category ?? null,
            },
            target: job.spec.to,
            options: job.spec.options,
            jobId: job.id,
          });
        }
        return rows.length === s.rows.length ? s : { ...s, rows };
      });
    },
    remove(id: string) {
      store.set((s) => ({ ...s, rows: s.rows.filter((r) => r.id !== id) }));
    },
    update(id: string, patch: Partial<Omit<FileRow, 'id' | 'file'>>) {
      store.set((s) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
    },
    updateMany(patches: ReadonlyMap<string, Partial<Omit<FileRow, 'id' | 'file'>>>) {
      store.set((s) => ({
        ...s,
        rows: s.rows.map((r) => (patches.has(r.id) ? { ...r, ...patches.get(r.id) } : r)),
      }));
    },
    removeWhere(predicate: (row: FileRow) => boolean) {
      store.set((s) => ({ ...s, rows: s.rows.filter((r) => !predicate(r)) }));
    },
    clear() {
      store.set({ rows: [], unsupported: [], truncated: false });
    },
    dismissUnsupported() {
      store.set((s) => ({ ...s, unsupported: [], truncated: false }));
    },
  };
}

export type FilesStore = ReturnType<typeof createFilesStore>;
