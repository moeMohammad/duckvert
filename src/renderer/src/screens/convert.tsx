import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FINISHED_STATUSES, type JobSpec } from '../../../shared/jobs.ts';
import type { OptionValues } from '../../../shared/options.ts';
import { visibleValues } from '../../../shared/options.ts';
import { routeKey } from '../../../shared/settings.ts';
import { BatchActions, enqueueRows, jobsOf, UnsupportedFiles } from '../components/batch.tsx';
import { DropZone } from '../components/drop-zone.tsx';
import { FileRowItem, ROW_HEIGHT, type RowActions } from '../components/file-row.tsx';
import { Icon } from '../components/icons.tsx';
import { VirtualList } from '../components/virtual-list.tsx';
import { announce } from '../lib/announce.ts';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import {
  commonTargets,
  fieldsFor,
  formatLabel,
  initialOptions,
  targetsFor,
} from '../lib/routes.ts';
import { useStore } from '../lib/use-store.ts';
import type { FileRow } from '../stores/files.ts';
import { files, jobs, settings } from '../stores/index.ts';
import { defaultOutputDir } from '../stores/settings.ts';

const selectRows = (s: ReturnType<typeof files.get>) => s;
const selectJobs = (s: ReturnType<typeof jobs.get>) => s;
const selectSettings = (s: ReturnType<typeof settings.get>) => s;

export async function addPaths(paths: string[]): Promise<void> {
  const r = await api.filesInspect({ paths });
  files.add(r.files, r.truncated);
}

function optionsForTarget(row: FileRow, to: string): OptionValues {
  const from = row.file.format ?? '';
  const fields = fieldsFor('convert', [from], to);
  return initialOptions(fields, settings.get().lastOptions[routeKey('convert', from, to)]);
}

export function ConvertScreen() {
  const state = useStore(files, selectRows);
  const jobMap = useStore(jobs, selectJobs);
  const prefs = useStore(settings, selectSettings);
  const [starting, setStarting] = useState(false);
  // Undefined until the user chooses something for this batch: Settings decides.
  const [chosenDir, setOutputDir] = useState<string | null | undefined>(undefined);
  const outputDir = chosenDir === undefined ? defaultOutputDir(prefs) : chosenDir;
  const [rejections, setRejections] = useState<Record<string, string>>({});

  const pending = state.rows.filter((r) => !r.jobId);
  const formatsKey = pending.map((r) => r.file.format ?? '').join('|');
  const allTargets = useMemo(
    () => commonTargets('convert', formatsKey === '' ? [] : formatsKey.split('|')),
    [formatsKey],
  );
  const { active, finished } = jobsOf(state.rows, jobMap);
  const canStart = !starting && pending.length > 0 && pending.every((r) => r.target !== null);

  // Announce when a batch finishes. Jobs are noted when they are enqueued, not when they are seen
  // running: updates arrive in batches, so a quick job can go straight from unknown to done.
  const unannounced = useRef(new Set<string>());
  useEffect(() => {
    for (const j of active) unannounced.current.add(j.id);
    if (unannounced.current.size === 0) return;
    const waiting = state.rows.some((r) => {
      if (!r.jobId || !unannounced.current.has(r.jobId)) return false;
      const job = jobMap.get(r.jobId);
      return job === undefined || !FINISHED_STATUSES.includes(job.status);
    });
    if (waiting) return;
    unannounced.current.clear();
    const done = finished.filter((j) => j.status === 'done').length;
    const failed = finished.filter((j) => j.status === 'failed').length;
    announce(UI.announceDone(done, failed));
  }, [active, finished, state.rows, jobMap]);

  const actions: RowActions = useMemo(
    () => ({
      setTarget: (row, to) =>
        files.update(row.id, { target: to, options: optionsForTarget(row, to) }),
      setOptions: (row, values) => files.update(row.id, { options: values }),
      remove: (row) => files.remove(row.id),
      cancel: (job) => void api.jobsCancel({ ids: [job.id] }),
      retry: (row, job) => {
        void api.jobsRetry({ ids: [job.id] }).then((r) => {
          const id = r.ids[0];
          if (!id) return;
          unannounced.current.add(id);
          files.update(row.id, { jobId: id });
        });
      },
      showInFolder: (path) => void api.shellShowInFolder({ path }),
      open: (path) => void api.shellOpenPath({ path }),
    }),
    [],
  );

  const start = useCallback(async () => {
    const rows = files.get().rows.filter((r) => !r.jobId && r.target);
    if (rows.length === 0) return;
    setStarting(true);
    try {
      const specs: JobSpec[] = rows.map((r) => {
        const from = r.file.format ?? '';
        const to = r.target ?? '';
        const fields = fieldsFor('convert', [from], to);
        const values = { ...optionsForTarget(r, to), ...r.options };
        return {
          op: 'convert',
          inputs: [{ path: r.file.path, format: from }],
          to,
          options: visibleValues(fields, values),
          outputDir,
        };
      });
      setRejections(await enqueueRows(files, rows, specs, (id) => unannounced.current.add(id)));
    } finally {
      setStarting(false);
    }
  }, [outputDir]);

  const pick = async () => {
    const r = await api.filesPick({ multiple: true });
    files.add(r.files, r.truncated);
  };

  const chooseFolder = async () => {
    const dir = await api.dialogPickFolder();
    if (dir) setOutputDir(dir);
  };

  const render = useCallback(
    (row: FileRow) => {
      const from = row.file.format ?? '';
      const job = row.jobId ? jobMap.get(row.jobId) : undefined;
      return (
        <li key={row.id}>
          <FileRowItem
            row={row}
            job={job}
            targets={targetsFor('convert', from)}
            fields={row.target ? fieldsFor('convert', [from], row.target) : []}
            actions={actions}
          />
          {rejections[row.id] && <p className="field-error">{rejections[row.id]}</p>}
        </li>
      );
    },
    [jobMap, actions, rejections],
  );

  return (
    <div className="convert">
      <div className="toolbar" role="toolbar" aria-label="Batch">
        <button type="button" onClick={pick}>
          <Icon name="plus" /> {UI.addFiles}
        </button>
        {allTargets.length > 0 && pending.length > 1 && (
          <label className="inline">
            {UI.convertAllTo}{' '}
            <select
              value=""
              onChange={(e) => {
                const to = e.target.value;
                const patches = new Map(
                  files
                    .get()
                    .rows.filter((r) => !r.jobId)
                    .map((r) => [r.id, { target: to, options: optionsForTarget(r, to) }]),
                );
                files.updateMany(patches);
              }}
            >
              <option value="" disabled>
                {UI.chooseTarget}
              </option>
              {allTargets.map((t) => (
                <option key={t} value={t}>
                  {formatLabel(t)}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="spacer" />
        <span className="output-choice">
          <span className="muted">{UI.outputLabel}:</span>{' '}
          <span className="output-path" title={outputDir ?? ''}>
            {outputDir ?? UI.outputBeside}
          </span>{' '}
          <button type="button" onClick={chooseFolder}>
            {UI.outputFolder}
          </button>
          {outputDir && (
            <button
              type="button"
              onClick={() => setOutputDir(null)}
              aria-label="Save next to the originals"
            >
              <Icon name="x" />
            </button>
          )}
        </span>
      </div>

      <DropZone
        onPaths={(p) => void addPaths(p)}
        compact={state.rows.length > 0 || state.unsupported.length > 0}
      >
        {state.truncated && <p className="warning">{UI.truncated(5000)}</p>}
        <UnsupportedFiles
          files={state.unsupported}
          label="Files that cannot be converted"
          onDismiss={files.dismissUnsupported}
        />
        {state.rows.length > 0 && (
          <VirtualList
            items={state.rows}
            rowHeight={ROW_HEIGHT}
            render={render}
            label="Files to convert"
          />
        )}
      </DropZone>

      <BatchActions
        rows={state.rows}
        active={active}
        finished={finished}
        canStart={canStart}
        onStart={() => void start()}
        onCancelAll={() => void api.jobsCancel({ ids: 'all' })}
        onClearFinished={() => {
          const done = new Set(finished.filter((j) => j.status === 'done').map((j) => j.id));
          files.removeWhere((r) => r.jobId !== null && done.has(r.jobId));
          void api.jobsClearFinished();
        }}
        onClearList={files.clear}
      />
    </div>
  );
}
