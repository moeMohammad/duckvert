// Compress: the same kind of file list as Convert, but every file keeps its format and one set
// of settings (a level, a target size or a percentage) applies to the whole batch.
import { useCallback, useMemo, useState } from 'react';
import type { FileInfo } from '../../../shared/files.ts';
import { FINISHED_STATUSES, type Job, type JobSpec } from '../../../shared/jobs.ts';
import { compressFields } from '../../../shared/option-presets.ts';
import { type OptionValues, visibleValues } from '../../../shared/options.ts';
import { DropZone } from '../components/drop-zone.tsx';
import { FileRowItem, ROW_HEIGHT, type RowActions } from '../components/file-row.tsx';
import { Icon } from '../components/icons.tsx';
import { OptionForm } from '../components/option-form.tsx';
import { VirtualList } from '../components/virtual-list.tsx';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import { fieldsFor, formatLabel, initialOptions, targetsFor } from '../lib/routes.ts';
import { createStore } from '../lib/store.ts';
import { useStore } from '../lib/use-store.ts';
import type { FileRow } from '../stores/files.ts';
import { compressFiles, files, jobs, settings } from '../stores/index.ts';
import { defaultOutputDir } from '../stores/settings.ts';

const selectRows = (s: ReturnType<typeof compressFiles.get>) => s;
const selectJobs = (s: ReturnType<typeof jobs.get>) => s;

/** What to suggest for formats Compress does not take (SPEC 4.2). */
const SUGGEST: Record<string, string> = {
  wav: 'FLAC (lossless) or MP3',
  aiff: 'FLAC (lossless) or MP3',
  bmp: 'PNG',
  tiff: 'PNG or JPEG',
};

export const compressible = (format: string | null) =>
  format !== null && targetsFor('compress', format).length > 0;

/** The screen's settings, narrowed to the fields this format's Compress route has. */
export function compressOptions(format: string, values: OptionValues): OptionValues {
  const fields = fieldsFor('compress', [format], format);
  const merged = { ...initialOptions(fields, undefined) };
  for (const f of fields) if (Object.hasOwn(values, f.key)) merged[f.key] = values[f.key] ?? null;
  return visibleValues(fields, merged);
}

// Outside the component, so the settings and the "convert instead" list survive a visit to
// another screen, as the file list does.
const FIELDS = compressFields();
const compressUi = createStore<{ values: OptionValues; elsewhere: FileInfo[] }>({
  values: initialOptions(FIELDS, undefined),
  elsewhere: [],
});
const selectUi = (s: { values: OptionValues; elsewhere: FileInfo[] }) => s;
const setValues = (values: OptionValues) => compressUi.set((s) => ({ ...s, values }));
const setElsewhere = (u: (old: FileInfo[]) => FileInfo[]) =>
  compressUi.set((s) => ({ ...s, elsewhere: u(s.elsewhere) }));

export function CompressScreen({ onConvertInstead }: { onConvertInstead(): void }) {
  const state = useStore(compressFiles, selectRows);
  const jobMap = useStore(jobs, selectJobs);
  const fields = FIELDS;
  const { values, elsewhere } = useStore(compressUi, selectUi);
  const [rejections, setRejections] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);

  const add = useCallback((result: { files: FileInfo[]; truncated: boolean }) => {
    const yes = result.files.filter((f) => f.format === null || compressible(f.format));
    const no = result.files.filter((f) => f.format !== null && !compressible(f.format));
    compressFiles.add(yes, result.truncated);
    setElsewhere((old) => [...old, ...no.filter((f) => !old.some((o) => o.path === f.path))]);
  }, []);

  const pending = state.rows.filter((r) => !r.jobId);
  const rowJobs = state.rows.map((r) => (r.jobId ? jobMap.get(r.jobId) : undefined));
  const active = rowJobs.filter(
    (j): j is Job => j !== undefined && !FINISHED_STATUSES.includes(j.status),
  );
  const finished = rowJobs.filter(
    (j): j is Job => j !== undefined && FINISHED_STATUSES.includes(j.status),
  );
  const targetMissing = values.mode === 'size' && typeof values.maxBytes !== 'number';
  const canStart = !starting && pending.length > 0 && !targetMissing;

  const actions: RowActions = useMemo(
    () => ({
      setTarget: () => {},
      setOptions: () => {},
      remove: (row) => compressFiles.remove(row.id),
      cancel: (job) => void api.jobsCancel({ ids: [job.id] }),
      retry: (row, job) => {
        void api.jobsRetry({ ids: [job.id] }).then((r) => {
          const id = r.ids[0];
          if (id) compressFiles.update(row.id, { jobId: id });
        });
      },
      showInFolder: (path) => void api.shellShowInFolder({ path }),
      open: (path) => void api.shellOpenPath({ path }),
    }),
    [],
  );

  const start = async () => {
    const rows = compressFiles.get().rows.filter((r) => !r.jobId && r.file.format);
    if (rows.length === 0) return;
    setStarting(true);
    try {
      const specs: JobSpec[] = rows.map((r) => {
        const format = r.file.format ?? '';
        return {
          op: 'compress',
          inputs: [{ path: r.file.path, format }],
          to: format,
          options: compressOptions(format, values),
          outputDir: defaultOutputDir(settings.get()),
        };
      });
      const res = await api.jobsEnqueue({ specs });
      const rejected = new Map(res.rejected.map((x) => [x.index, x.message]));
      const patches = new Map<string, { jobId: string }>();
      const errors: Record<string, string> = {};
      let k = 0;
      rows.forEach((r, i) => {
        const message = rejected.get(i);
        if (message !== undefined) errors[r.id] = message;
        else {
          const id = res.ids[k++];
          if (id) patches.set(r.id, { jobId: id });
        }
      });
      compressFiles.updateMany(patches);
      setRejections(errors);
    } finally {
      setStarting(false);
    }
  };

  const render = useCallback(
    (row: FileRow) => (
      <li key={row.id}>
        <FileRowItem
          row={row}
          job={row.jobId ? jobMap.get(row.jobId) : undefined}
          targets={[]}
          fields={[]}
          actions={actions}
          compress
        />
        {rejections[row.id] && <p className="field-error">{rejections[row.id]}</p>}
      </li>
    ),
    [jobMap, actions, rejections],
  );

  return (
    <div className="compress">
      <div className="toolbar" role="toolbar" aria-label="Batch">
        <button type="button" onClick={async () => add(await api.filesPick({ multiple: true }))}>
          <Icon name="plus" /> {UI.addFiles}
        </button>
      </div>

      <section className="compress-settings" aria-label={UI.compressSettings}>
        <OptionForm fields={fields} values={values} onChange={setValues} />
      </section>

      <DropZone
        onPaths={async (paths) => add(await api.filesInspect({ paths }))}
        compact={state.rows.length > 0 || elsewhere.length > 0}
      >
        {elsewhere.length > 0 && (
          <details className="unsupported" open>
            <summary>
              {UI.notCompressibleTitle} ({elsewhere.length})
            </summary>
            <ul aria-label={UI.notCompressibleTitle}>
              {elsewhere.map((f) => (
                <li key={f.path}>
                  <span className="file-name">{f.name}</span> —{' '}
                  <span className="muted">
                    {UI.notCompressible(formatLabel(f.format), SUGGEST[f.format ?? ''] ?? null)}
                  </span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                files.add(elsewhere);
                setElsewhere(() => []);
                onConvertInstead();
              }}
            >
              {UI.convertInstead}
            </button>{' '}
            <button type="button" onClick={() => setElsewhere(() => [])}>
              {UI.close}
            </button>
          </details>
        )}
        {state.unsupported.length > 0 && (
          <details className="unsupported" open>
            <summary>
              {UI.unsupportedTitle} ({state.unsupported.length})
            </summary>
            <ul aria-label="Files that cannot be read">
              {state.unsupported.map((f) => (
                <li key={f.path}>
                  <span className="file-name">{f.name}</span> —{' '}
                  <span className="muted">{f.reason}</span>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => compressFiles.dismissUnsupported()}>
              {UI.close}
            </button>
          </details>
        )}
        {state.rows.length > 0 && (
          <VirtualList
            items={state.rows}
            rowHeight={ROW_HEIGHT}
            render={render}
            label={UI.filesToCompress}
          />
        )}
      </DropZone>

      <div className="actions">
        <button type="button" className="primary" disabled={!canStart} onClick={() => void start()}>
          <Icon name="play" /> {UI.start}
        </button>
        <button
          type="button"
          disabled={active.length === 0}
          onClick={() => void api.jobsCancel({ ids: active.map((j) => j.id) })}
        >
          {UI.cancelAll}
        </button>
        <button
          type="button"
          disabled={finished.length === 0}
          onClick={() => {
            const done = new Set(finished.filter((j) => j.status === 'done').map((j) => j.id));
            compressFiles.removeWhere((r) => r.jobId !== null && done.has(r.jobId));
          }}
        >
          {UI.clearFinished}
        </button>
        <button
          type="button"
          disabled={state.rows.length === 0 || active.length > 0}
          onClick={() => compressFiles.clear()}
        >
          {UI.clearList}
        </button>
      </div>
    </div>
  );
}
