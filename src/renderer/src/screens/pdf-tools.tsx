// PDF tools: merge, split, images → PDF, PDF → images. Options come from the descriptors and
// are rendered by the generic form; the lists here only add ordering.
import { useMemo, useState } from 'react';
import type { FileInfo } from '../../../shared/files.ts';
import type { Job, JobSpec, Op } from '../../../shared/jobs.ts';
import { type OptionValues, visibleValues } from '../../../shared/options.ts';
import { parseRanges } from '../../../shared/pages.ts';
import { DropZone } from '../components/drop-zone.tsx';
import { Icon } from '../components/icons.tsx';
import { OptionForm } from '../components/option-form.tsx';
import { PdfThumbnail } from '../components/pdf-thumbnail.tsx';
import { api } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';
import { failureText, UI } from '../lib/messages.ts';
import { moveItem } from '../lib/reorder.ts';
import { fieldsFor, initialOptions } from '../lib/routes.ts';
import { createStore } from '../lib/store.ts';
import { useStore } from '../lib/use-store.ts';
import { jobs, settings } from '../stores/index.ts';
import { defaultOutputDir } from '../stores/settings.ts';

type Tool = 'merge' | 'split' | 'images' | 'pdf-images';

const TOOLS: { id: Tool; label: string; category: 'pdf' | 'image'; ordered: boolean }[] = [
  { id: 'merge', label: 'Merge', category: 'pdf', ordered: true },
  { id: 'split', label: 'Split', category: 'pdf', ordered: false },
  { id: 'images', label: 'Images to PDF', category: 'image', ordered: true },
  { id: 'pdf-images', label: 'PDF to images', category: 'pdf', ordered: false },
];

const selectJobs = (s: ReturnType<typeof jobs.get>) => s;

interface PdfToolsState {
  tool: Tool;
  lists: Record<Tool, FileInfo[]>;
  values: Record<string, OptionValues>;
  imageFormat: string;
  started: string[];
}

// Outside the component, so the lists survive a visit to another screen.
const pdfTools = createStore<PdfToolsState>({
  tool: 'merge',
  lists: { merge: [], split: [], images: [], 'pdf-images': [] },
  values: {},
  imageFormat: 'png',
  started: [],
});
const selectPdfTools = (s: PdfToolsState) => s;
type Update<T> = T | ((old: T) => T);
function setter<K extends keyof PdfToolsState>(key: K) {
  return (u: Update<PdfToolsState[K]>) =>
    pdfTools.set((s) => ({
      ...s,
      [key]:
        typeof u === 'function' ? (u as (old: PdfToolsState[K]) => PdfToolsState[K])(s[key]) : u,
    }));
}
const setTool = setter('tool');
const setLists = setter('lists');
const setValues = setter('values');
const setImageFormat = setter('imageFormat');
const setStarted = setter('started');

function routeFor(
  tool: Tool,
  files: FileInfo[],
  imageFormat: string,
): { op: Op; from: string[]; to: string } {
  const formats = files.map((f) => f.format ?? '');
  switch (tool) {
    case 'merge':
      return { op: 'merge', from: formats.length > 0 ? formats : ['pdf', 'pdf'], to: 'pdf' };
    case 'split':
      return { op: 'split', from: ['pdf'], to: 'pdf' };
    case 'images':
      return {
        op: files.length > 1 ? 'merge' : 'convert',
        from: formats.length > 0 ? formats : ['png'],
        to: 'pdf',
      };
    case 'pdf-images':
      return { op: 'convert', from: ['pdf'], to: imageFormat };
  }
}

function FileList({
  files,
  ordered,
  thumbnails,
  onChange,
}: {
  files: FileInfo[];
  ordered: boolean;
  thumbnails: boolean;
  onChange(files: FileInfo[]): void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  return (
    <ol className="reorder-list" aria-label="Files">
      {files.map((f, i) => (
        <li
          key={f.path}
          draggable={ordered}
          onDragStart={() => setDrag(i)}
          onDragOver={(e) => {
            if (drag !== null) e.preventDefault();
          }}
          onDrop={(e) => {
            if (drag === null) return;
            e.preventDefault();
            e.stopPropagation();
            onChange(moveItem(files, drag, i));
            setDrag(null);
          }}
        >
          {thumbnails && <PdfThumbnail file={f} />}
          <span className="file-name" title={f.path}>
            {ordered ? `${i + 1}. ` : ''}
            {f.name}
          </span>
          <span className="muted">{formatBytes(f.bytes)}</span>
          {ordered && (
            <>
              <button
                type="button"
                className="icon-button"
                aria-label={`Move ${f.name} up`}
                disabled={i === 0}
                onClick={() => onChange(moveItem(files, i, 'up'))}
              >
                <Icon name="up" />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Move ${f.name} down`}
                disabled={i === files.length - 1}
                onClick={() => onChange(moveItem(files, i, 'down'))}
              >
                <Icon name="down" />
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={`${UI.remove} ${f.name}`}
            onClick={() => onChange(files.filter((x) => x !== f))}
          >
            <Icon name="x" />
          </button>
        </li>
      ))}
    </ol>
  );
}

function JobLine({ job }: { job: Job }) {
  const out = job.outputs[0];
  const name = job.spec.inputs.map((i) => i.path.split(/[\\/]/).pop()).join(', ');
  return (
    <li className="job-line">
      <span className="file-name" title={name}>
        {name}
      </span>
      {job.status === 'running' && (
        <progress
          aria-label={`Progress for ${name}`}
          {...(job.progress === null ? {} : { value: job.progress, max: 1 })}
        />
      )}
      <span className={`status status-${job.status}`}>
        {job.status === 'failed' ? failureText(job.error) : UI.status[job.status]}
      </span>
      {job.status === 'done' && out && (
        <>
          <span className="muted">
            {job.outputs.length > 1 ? `${job.outputs.length} files` : formatBytes(out.bytes)}
          </span>
          <button type="button" onClick={() => void api.shellShowInFolder({ path: out.path })}>
            {UI.showInFolder}
          </button>
        </>
      )}
    </li>
  );
}

export function PdfToolsScreen() {
  const { tool, lists, values, imageFormat, started } = useStore(pdfTools, selectPdfTools);
  const [error, setError] = useState<string | null>(null);
  const jobMap = useStore(jobs, selectJobs);
  const meta = TOOLS.find((t) => t.id === tool) ?? (TOOLS[0] as (typeof TOOLS)[number]);
  const files = lists[tool];
  const route = routeFor(tool, files, imageFormat);
  const fromKey = route.from.join('|');
  const fields = useMemo(
    () => fieldsFor(route.op, fromKey.split('|'), route.to),
    [route.op, fromKey, route.to],
  );
  const key = `${tool}:${route.to}`;
  const current = values[key] ?? initialOptions(fields, undefined);

  const textOf = (v: unknown) => (typeof v === 'string' ? v : '');
  // Split needs ranges; for PDF to images an empty field means every page.
  let rangeText: string | null = null;
  if (tool === 'split' && current.mode === 'ranges') rangeText = textOf(current.ranges);
  else if (tool === 'pdf-images') rangeText = textOf(current.pages).trim() || null;
  const parsed = rangeText === null ? null : parseRanges(rangeText);
  const rangeError = parsed === null || parsed.ok ? null : parsed.error;

  const wrongKind = files.filter((f) => f.category !== meta.category);
  const enough = tool === 'merge' ? files.length >= 2 : files.length >= 1;
  const canStart = enough && wrongKind.length === 0 && rangeError === null;

  const add = async (result: { files: FileInfo[] }) => {
    const usable = result.files.filter((f) => f.format !== null);
    setLists((l) => ({
      ...l,
      [tool]: [...l[tool], ...usable.filter((f) => !l[tool].some((x) => x.path === f.path))],
    }));
  };

  const start = async () => {
    setError(null);
    const options = visibleValues(fields, current);
    const outputDir = defaultOutputDir(settings.get());
    // Merge and images to PDF make one job of all files; the other tools one job per file.
    const groups = tool === 'merge' || tool === 'images' ? [files] : files.map((f) => [f]);
    const specs: JobSpec[] = groups.map((group) => ({
      op: route.op,
      inputs: group.map((f) => ({ path: f.path, format: f.format ?? '' })),
      to: route.to,
      options,
      outputDir,
    }));
    const res = await api.jobsEnqueue({ specs });
    if (res.rejected.length > 0) setError(res.rejected.map((r) => r.message).join(' '));
    setStarted((s) => [...res.ids, ...s]);
  };

  return (
    <div className="pdf-tools">
      <fieldset className="segmented" aria-label="Tool">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === tool}
            onClick={() => setTool(t.id)}
          >
            {t.label}
          </button>
        ))}
      </fieldset>
      <div className="toolbar">
        <button
          type="button"
          onClick={async () =>
            add(await api.filesPick({ multiple: true, category: meta.category }))
          }
        >
          <Icon name="plus" /> {UI.addFiles}
        </button>
        {tool === 'pdf-images' && (
          <label className="inline">
            Image format{' '}
            <select value={imageFormat} onChange={(e) => setImageFormat(e.target.value)}>
              <option value="png">PNG</option>
              <option value="jpg">JPEG</option>
              <option value="webp">WebP</option>
            </select>
          </label>
        )}
      </div>
      <DropZone
        compact={files.length > 0}
        onPaths={async (paths) => add(await api.filesInspect({ paths }))}
      >
        {files.length > 0 && (
          <FileList
            files={files}
            ordered={meta.ordered}
            thumbnails={tool === 'merge'}
            onChange={(f) => setLists((l) => ({ ...l, [tool]: f }))}
          />
        )}
      </DropZone>
      {wrongKind.length > 0 && (
        <p className="field-error">
          {meta.category === 'pdf'
            ? 'This tool takes PDF files only.'
            : 'This tool takes images only.'}
        </p>
      )}
      {fields.length > 0 && (
        <details className="tool-options" open>
          <summary>{UI.options}</summary>
          <OptionForm
            fields={fields}
            values={current}
            onChange={(v) => setValues((all) => ({ ...all, [key]: v }))}
          />
          {rangeError && (
            <p className="field-error" role="alert">
              {rangeError}
            </p>
          )}
        </details>
      )}
      <div className="actions">
        <button type="button" className="primary" disabled={!canStart} onClick={() => void start()}>
          <Icon name="play" /> {UI.start}
        </button>
        {tool === 'merge' && files.length < 2 && (
          <span className="muted">Add at least two PDFs.</span>
        )}
      </div>
      {error && <p className="field-error">{error}</p>}
      {started.length > 0 && (
        <ul className="job-lines" aria-label="Results">
          {started.map((id) => {
            const j = jobMap.get(id);
            return j ? <JobLine key={id} job={j} /> : null;
          })}
        </ul>
      )}
    </div>
  );
}
