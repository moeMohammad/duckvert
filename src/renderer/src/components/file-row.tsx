import { memo, useState } from 'react';
import type { Job } from '../../../shared/jobs.ts';
import type { OptionField, OptionValues } from '../../../shared/options.ts';
import { formatBytes, savedPercent } from '../lib/format.ts';
import { errorMessage, UI, WARNING_MESSAGES } from '../lib/messages.ts';
import { formatLabel } from '../lib/routes.ts';
import type { FileRow } from '../stores/files.ts';
import { DetailsDialog } from './details-dialog.tsx';
import { Icon } from './icons.tsx';
import { Modal } from './modal.tsx';
import { OptionForm } from './option-form.tsx';

export const ROW_HEIGHT = 64;

export interface RowActions {
  setTarget(row: FileRow, to: string): void;
  setOptions(row: FileRow, values: OptionValues): void;
  remove(row: FileRow): void;
  cancel(job: Job): void;
  retry(row: FileRow, job: Job): void;
  showInFolder(path: string): void;
  open(path: string): void;
}

function JobState({ row, job, actions }: { row: FileRow; job: Job; actions: RowActions }) {
  const [details, setDetails] = useState(false);
  const name = row.file.name;
  const out = job.outputs[0];
  const totalOut = job.outputs.reduce((n, o) => n + o.bytes, 0);
  const warnings = job.warnings.map((w) => WARNING_MESSAGES[w.code] ?? w.message);
  return (
    <div className="row-state">
      {(job.status === 'running' || job.status === 'queued' || job.status === 'waiting-engine') && (
        <>
          <span className="status">{UI.status[job.status]}</span>
          {job.status === 'running' && (
            <progress
              aria-label={`Progress for ${name}`}
              {...(job.progress === null ? {} : { value: job.progress, max: 1 })}
            />
          )}
          {job.note && <span className="muted">{job.note}</span>}
          <button
            type="button"
            className="icon-button"
            aria-label={`${UI.cancel} ${name}`}
            onClick={() => actions.cancel(job)}
          >
            <Icon name="stop" />
          </button>
        </>
      )}
      {job.status === 'done' && (
        <>
          <span className="status status-done">
            <Icon name="check" />{' '}
            {job.skipped === 'already-optimal' ? UI.alreadyOptimal : UI.status.done}
          </span>
          {out && (
            <span className="muted">
              {formatBytes(totalOut)}
              {job.outputs.length > 1 ? ` in ${job.outputs.length} files` : ''}
              {totalOut < job.inputBytes
                ? ` (${savedPercent(job.inputBytes, totalOut)}% smaller)`
                : ''}
            </span>
          )}
          {warnings.length > 0 && (
            <span className="warning" title={warnings.join('\n')}>
              <Icon name="warning" /> {warnings[0]}
            </span>
          )}
          {out && (
            <>
              <button
                type="button"
                onClick={() => actions.showInFolder(out.path)}
                aria-label={`${UI.showInFolder}: ${name}`}
              >
                {UI.showInFolder}
              </button>
              <button
                type="button"
                onClick={() => actions.open(out.path)}
                aria-label={`${UI.open}: ${name}`}
              >
                {UI.open}
              </button>
            </>
          )}
        </>
      )}
      {(job.status === 'failed' || job.status === 'cancelled') && (
        <>
          <span className={`status status-${job.status}`}>
            {job.status === 'failed' ? errorMessage(job.error?.code) : UI.status.cancelled}
          </span>
          {job.status === 'failed' && (
            <button
              type="button"
              onClick={() => setDetails(true)}
              aria-label={`${UI.details}: ${name}`}
            >
              {UI.details}
            </button>
          )}
          <button
            type="button"
            onClick={() => actions.retry(row, job)}
            aria-label={`${UI.retry}: ${name}`}
          >
            {UI.retry}
          </button>
          {details && <DetailsDialog job={job} open={details} onClose={() => setDetails(false)} />}
        </>
      )}
    </div>
  );
}

function FileRowView({
  row,
  job,
  targets,
  fields,
  actions,
  compress = false,
}: {
  row: FileRow;
  job: Job | undefined;
  targets: readonly string[];
  fields: readonly OptionField[];
  actions: RowActions;
  /** Compress rows keep their format and share the screen's settings: no target, no gear. */
  compress?: boolean;
}) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const name = row.file.name;
  return (
    <div className="file-row" style={{ minHeight: ROW_HEIGHT }}>
      <div className="file-info">
        <span className="file-name" title={row.file.path}>
          {name}
        </span>
        <span className="muted">
          {formatBytes(row.file.bytes)} · {formatLabel(row.file.format)}
          {row.file.note && (
            <span className="note" title={row.file.note}>
              {' '}
              · <Icon name="info" /> {row.file.note}
            </span>
          )}
        </span>
      </div>
      {job ? (
        <JobState row={row} job={job} actions={actions} />
      ) : compress ? (
        <div className="row-controls">
          <button
            type="button"
            className="icon-button"
            aria-label={`${UI.remove} ${name}`}
            onClick={() => actions.remove(row)}
          >
            <Icon name="x" />
          </button>
        </div>
      ) : (
        <div className="row-controls">
          <select
            aria-label={`Target format for ${name}`}
            value={row.target ?? ''}
            onChange={(e) => actions.setTarget(row, e.target.value)}
          >
            <option value="" disabled>
              {UI.chooseTarget}
            </option>
            {targets.map((t) => (
              <option key={t} value={t}>
                {formatLabel(t)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="icon-button"
            aria-label={`${UI.options} for ${name}`}
            disabled={!row.target}
            onClick={() => setOptionsOpen(true)}
          >
            <Icon name="gear" />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`${UI.remove} ${name}`}
            onClick={() => actions.remove(row)}
          >
            <Icon name="x" />
          </button>
          {optionsOpen && row.target && (
            <Modal
              title={`${UI.options}: ${formatLabel(row.file.format)} → ${formatLabel(row.target)}`}
              open
              onClose={() => setOptionsOpen(false)}
            >
              <OptionForm
                fields={fields}
                values={row.options}
                onChange={(v) => actions.setOptions(row, v)}
              />
            </Modal>
          )}
        </div>
      )}
    </div>
  );
}

export const FileRowItem = memo(FileRowView);
