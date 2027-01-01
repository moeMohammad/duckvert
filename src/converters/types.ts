// The converter contract (IMPLEMENTATION.md section 5). Descriptors are pure data and are
// imported by main and the renderer; runners are imported by the worker only.
import type { Arity, JobInput, Lane, Op, Warning } from '../shared/jobs.ts';
import type { OptionField, OptionValue } from '../shared/options.ts';

export type { Arity, Lane, Op };

export interface Route {
  op: Op;
  /** Format IDs accepted as input. */
  from: string[];
  /** Format IDs produced. For 'compress' this is empty: the output format equals the input's. */
  to: string[];
  arity: Arity;
}

export interface ResolvedRoute {
  op: Op;
  from: string[];
  to: string;
}

export interface ConverterDescriptor {
  id: string;
  /** Any route that runs LibreOffice returns 'office'. */
  lane: Lane | ((route: ResolvedRoute) => Lane);
  /** Set if every route needs LibreOffice. */
  engine?: 'libreoffice';
  /** Or decide per route (markup → docx). */
  needsEngine?(route: ResolvedRoute): boolean;
  routes: Route[];
  options(route: ResolvedRoute): OptionField[];
}

export interface PageSetup {
  pageSize: 'A4' | 'Letter' | 'Legal' | 'A3' | 'A5';
  landscape: boolean;
  /** Millimetres. */
  marginMm: number;
  printBackground: boolean;
}

export interface RunRequest {
  op: Op;
  /** Absolute paths. */
  inputs: JobInput[];
  to: string;
  /** Validated, defaults filled. */
  options: Record<string, OptionValue>;
  /** Write outputs here, nowhere else. */
  stagingDir: string;
  /** Suggested stem for outputs. */
  baseName: string;
}

export interface EnginePaths {
  ffmpeg: string;
  ffprobe: string;
  soffice?: string;
  loProfileDir?: string;
  /** LibreOffice time limit per file. */
  officeTimeoutMs?: number;
}

export interface RunContext {
  signal: AbortSignal;
  /** null = indeterminate */
  progress(fraction: number | null, note?: string): void;
  log(line: string): void;
  /** Report a child process so main can kill it if the worker stops answering. */
  spawned(pid: number): void;
  engines: EnginePaths;
  host: { printToPdf(htmlPath: string, outPath: string, page: PageSetup): Promise<void> };
}

export interface RunResult {
  /** Paths inside stagingDir, in order. */
  outputs: string[];
  warnings: Warning[];
  skipped?: 'already-optimal';
  /** Several outputs keep their own file names (e.g. one CSV per sheet) instead of `<stem>-001`. */
  keepNames?: boolean;
  /** An empty output is the honest result (text of a scanned PDF). */
  allowEmpty?: boolean;
}

export interface ConverterRunner {
  id: string;
  run(req: RunRequest, ctx: RunContext): Promise<RunResult>;
}

export function laneOf(descriptor: ConverterDescriptor, route: ResolvedRoute): Lane {
  return typeof descriptor.lane === 'function' ? descriptor.lane(route) : descriptor.lane;
}

export function needsLibreOffice(descriptor: ConverterDescriptor, route: ResolvedRoute): boolean {
  if (descriptor.engine === 'libreoffice') return true;
  return descriptor.needsEngine?.(route) ?? false;
}

/** Every (op, from, to) a route covers. */
export function expandRoute(route: Route): { op: Op; from: string; to: string }[] {
  const out: { op: Op; from: string; to: string }[] = [];
  for (const from of route.from) {
    const targets = route.op === 'compress' ? [from] : route.to;
    for (const to of targets) {
      if (route.op === 'convert' && from === to) continue;
      out.push({ op: route.op, from, to });
    }
  }
  return out;
}

export function routeMatches(
  route: Route,
  op: Op,
  fromFormats: readonly string[],
  to: string,
): boolean {
  if (route.op !== op || fromFormats.length === 0) return false;
  if (!fromFormats.every((f) => route.from.includes(f))) return false;
  if (op === 'compress') {
    if (!fromFormats.every((f) => f === to)) return false;
  } else if (!route.to.includes(to)) {
    return false;
  }
  if (op === 'convert' && fromFormats.length === 1 && fromFormats[0] === to) return false;
  switch (route.arity) {
    case 'one-to-one':
    case 'one-to-many':
      return fromFormats.length === 1;
    case 'many-to-one':
      return fromFormats.length >= 2;
  }
}

// Worker protocol (IMPLEMENTATION.md section 8). Shared by main's worker pool and the worker.
export interface RunMessage {
  type: 'run';
  jobId: string;
  converterId: string;
  request: RunRequest;
  engines: EnginePaths;
}
export interface CancelMessage {
  type: 'cancel';
  jobId: string;
}
export interface HostResultMessage {
  type: 'host-result';
  callId: number;
  ok: boolean;
  error?: string;
}
/** Render one page of a PDF (lib/pdf-preview.ts). Not a job: nothing is written. */
export interface PreviewMessage {
  type: 'preview';
  id: number;
  path: string;
  /** 1-based. */
  page: number;
}
export type MainToWorker = RunMessage | CancelMessage | HostResultMessage | PreviewMessage;

export interface PdfPreviewData {
  pages: number;
  /** JPEG. */
  image: Uint8Array;
}

export type WorkerResult =
  | {
      ok: true;
      outputs: string[];
      warnings: Warning[];
      skipped?: 'already-optimal';
      keepNames?: boolean;
    }
  | { ok: false; error: { code: string; message: string; file?: string } };

export type WorkerToMain =
  | { type: 'ready' }
  | { type: 'spawned'; jobId: string; pid: number }
  | { type: 'progress'; jobId: string; fraction: number | null; note?: string }
  | { type: 'log'; jobId: string; line: string }
  | { type: 'host-call'; callId: number; method: string; args: unknown[] }
  | ({ type: 'result'; jobId: string } & WorkerResult)
  | ({ type: 'preview-result'; id: number; ok: true } & PdfPreviewData)
  | { type: 'preview-result'; id: number; ok: false };
