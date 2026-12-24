// The job queue: three FIFO lanes with their own limits, the single source of truth for job
// state. Every change goes out as one JobEvent carrying only the changed fields.
import { basename } from 'node:path';
import type { EnginePaths, RunMessage, WorkerResult } from '../../converters/types.ts';
import {
  ConvertError,
  type ErrorCode,
  FINISHED_STATUSES,
  isErrorCode,
  type Job,
  type JobEvent,
  type JobSpec,
  type JobStatus,
  type Lane,
} from '../../shared/jobs.ts';
import { fileSystemRules, outputStem } from '../../shared/naming.ts';
import { type OptionValue, validateOptions } from '../../shared/options.ts';
import { lightLimit, routeKey, type Settings } from '../../shared/settings.ts';
import type { Registry } from '../registry.ts';
import { type CommitRequest, type CommitResult, destinationFor } from './commit.ts';
import type { RunCallbacks, RunHandle } from './worker-pool.ts';

export const LOG_LINES = 200;
export const PROGRESS_INTERVAL_MS = 100;

const TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ['running', 'cancelled', 'waiting-engine', 'failed'],
  'waiting-engine': ['queued', 'failed', 'cancelled'],
  running: ['done', 'failed', 'cancelled'],
  done: [],
  failed: [],
  cancelled: [],
};

export interface PoolLike {
  run(lane: Lane, message: RunMessage, callbacks: RunCallbacks): RunHandle;
}

export interface StagingLike {
  create(jobId: string, destDir: string): Promise<string>;
  remove(stagingDir: string): Promise<void>;
}

export interface LibreOfficeGate {
  /** Whether LibreOffice can be used right now (locates it if needed). */
  available(): Promise<{ soffice: string; profileDir: string } | null>;
  /** Ask the renderer to show the "LibreOffice is needed" dialog. */
  requestInstall(): void;
}

export interface DrainSummary {
  done: number;
  failed: number;
  cancelled: number;
}

export interface QueueDeps {
  registry: Registry;
  pool: PoolLike;
  staging: StagingLike;
  commit(request: CommitRequest): Promise<CommitResult>;
  settings(): Settings;
  engines(): EnginePaths;
  libreoffice?: LibreOfficeGate;
  emit(event: JobEvent): void;
  cores: number;
  platform: NodeJS.Platform;
  statBytes(path: string): Promise<number>;
  newId(): string;
  now?: () => number;
  log?: {
    warn(message: string, data?: unknown): void;
    info?(message: string, data?: unknown): void;
  };
  rememberOptions?(key: string, values: Record<string, OptionValue>): void;
  onDrained?(summary: DrainSummary): void;
  onProgressBar?(value: number | null): void;
}

export interface EnqueueResult {
  ids: string[];
  rejected: { index: number; code: ErrorCode; message: string }[];
}

interface Internal {
  job: Job;
  log: string[];
  handle: RunHandle | null;
  stagingDir: string | null;
  cancelRequested: boolean;
  lastProgressAt: number;
  pendingProgress: { fraction: number | null; note?: string } | null;
  progressTimer: ReturnType<typeof setTimeout> | null;
  needsEngine: boolean;
}

export interface Queue {
  enqueue(specs: JobSpec[]): Promise<EnqueueResult>;
  cancel(ids: string[] | 'all'): void;
  retry(ids: string[]): Promise<string[]>;
  clearFinished(): void;
  list(): Job[];
  get(id: string): Job | undefined;
  /** Known input and output paths, for shell:* requests. */
  knownPaths(): Set<string>;
  engineInstalled(): void;
  engineDeclined(): void;
  /** Cancel everything and wait until running jobs have cleaned up. */
  shutdown(timeoutMs?: number): Promise<void>;
  activeCount(): number;
}

export function shouldNotify(summary: DrainSummary, focused: boolean, enabled: boolean): boolean {
  if (!enabled || focused) return false;
  return summary.done + summary.failed > 0;
}

export function createQueue(deps: QueueDeps): Queue {
  const now = deps.now ?? Date.now;
  const jobs = new Map<string, Internal>();
  let order: string[] = [];
  const running: Record<Lane, Set<string>> = {
    light: new Set(),
    heavy: new Set(),
    office: new Set(),
  };
  // Queued job IDs per lane, first in first out, and the number of jobs not yet finished. Both
  // are kept by `transition`, so finishing a job does not walk the whole batch: with 10,000 files
  // those walks cost main 6 s of CPU.
  const queued: Record<Lane, Set<string>> = {
    light: new Set(),
    heavy: new Set(),
    office: new Set(),
  };
  let unfinished = 0;
  let summary: DrainSummary = { done: 0, failed: 0, cancelled: 0 };
  let engineAsked = false;
  let drainWaiters: (() => void)[] = [];

  const limit = (lane: Lane): number => {
    const s = deps.settings();
    if (lane === 'light') return lightLimit(s.concurrency.light, deps.cores);
    if (lane === 'heavy') return s.concurrency.heavy;
    return 1;
  };

  const patch = (it: Internal, changes: Partial<Job>) => {
    const changed: Partial<Job> = {};
    for (const [k, v] of Object.entries(changes) as [keyof Job, unknown][]) {
      if (JSON.stringify(it.job[k]) !== JSON.stringify(v)) {
        (changed as Record<string, unknown>)[k] = v;
        (it.job as unknown as Record<string, unknown>)[k] = v;
      }
    }
    if (Object.keys(changed).length > 0)
      deps.emit({ type: 'updated', id: it.job.id, patch: structuredClone(changed) });
  };

  const transition = (it: Internal, status: JobStatus, extra: Partial<Job> = {}): boolean => {
    if (!TRANSITIONS[it.job.status].includes(status)) {
      deps.log?.warn(`refused job transition ${it.job.status} → ${status} for ${it.job.id}`);
      return false;
    }
    if (it.progressTimer) {
      clearTimeout(it.progressTimer);
      it.progressTimer = null;
    }
    const pending = it.pendingProgress;
    it.pendingProgress = null;
    const changes: Partial<Job> = { ...extra, status };
    if (pending && status === 'done') changes.progress = 1;
    else if (pending && !('progress' in extra)) changes.progress = pending.fraction;
    if (FINISHED_STATUSES.includes(status)) changes.finishedAt = now();
    patch(it, changes);
    if (status === 'queued') queued[it.job.lane].add(it.job.id);
    else queued[it.job.lane].delete(it.job.id);
    if (FINISHED_STATUSES.includes(status)) unfinished--;
    if (status === 'done') summary.done++;
    if (status === 'failed') summary.failed++;
    if (status === 'cancelled') summary.cancelled++;
    return true;
  };

  const updateProgressBar = () => {
    const ids = [...running.light, ...running.heavy, ...running.office];
    if (ids.length === 0) {
      // Nothing runs, so every unfinished job is queued or waiting for LibreOffice.
      deps.onProgressBar?.(unfinished > 0 ? 0 : null);
      return;
    }
    let sum = 0;
    for (const id of ids) sum += jobs.get(id)?.job.progress ?? 0;
    deps.onProgressBar?.(sum / ids.length);
  };

  const checkDrained = () => {
    if (unfinished > 0) return;
    updateProgressBar();
    const s = summary;
    summary = { done: 0, failed: 0, cancelled: 0 };
    if (s.done + s.failed + s.cancelled > 0) deps.onDrained?.(s);
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const w of waiters) w();
  };

  const fail = (it: Internal, code: ErrorCode, message: string, file?: string) => {
    const status: JobStatus = code === 'cancelled' ? 'cancelled' : 'failed';
    transition(
      it,
      status,
      status === 'failed'
        ? {
            error: {
              code,
              message,
              ...(file === undefined ? {} : { file }),
              log: it.log.slice(-LOG_LINES),
            },
          }
        : {},
    );
  };

  const finishRun = async (it: Internal, result: WorkerResult) => {
    const lane = it.job.lane;
    // Decide the outcome first, clean up staging, and only then publish the terminal state, so
    // anyone who sees "done" or "failed" also sees a clean destination.
    let outcome: () => void;
    try {
      if (it.cancelRequested) {
        outcome = () => transition(it, 'cancelled');
      } else if (!result.ok) {
        const code = isErrorCode(result.error.code) ? result.error.code : 'internal';
        const { message, file } = result.error;
        outcome = () => fail(it, code, message, file);
      } else if (result.skipped) {
        const { warnings, skipped } = result;
        outcome = () => transition(it, 'done', { progress: 1, outputs: [], warnings, skipped });
      } else {
        const committed = await deps.commit({
          op: it.job.spec.op,
          inputs: it.job.spec.inputs,
          destDir: destinationFor(it.job.spec.outputDir, it.job.spec.inputs),
          outputs: result.outputs,
          keepNames: result.keepNames,
          onConflict: deps.settings().onConflict,
          rules: fileSystemRules(deps.platform),
        });
        const warnings = [...result.warnings, ...committed.warnings];
        outcome = () =>
          transition(it, 'done', { progress: 1, outputs: committed.outputs, warnings });
      }
    } catch (err) {
      const e = err instanceof ConvertError ? err : new ConvertError('internal', String(err));
      outcome = () => fail(it, e.code, e.message);
    }
    if (it.stagingDir) await deps.staging.remove(it.stagingDir).catch(() => {});
    it.stagingDir = null;
    it.handle = null;
    outcome();
    running[lane].delete(it.job.id);
    schedule();
    checkDrained();
  };

  const onProgress = (it: Internal, fraction: number | null, note?: string) => {
    if (it.job.status !== 'running') return;
    let f = fraction;
    if (f !== null) {
      f = Math.min(1, Math.max(0, Number.isFinite(f) ? f : 0));
      const prev = it.pendingProgress?.fraction ?? it.job.progress;
      if (prev !== null && f < prev) f = prev;
    }
    it.pendingProgress = { fraction: f, ...(note === undefined ? {} : { note }) };
    const flush = () => {
      it.progressTimer = null;
      const p = it.pendingProgress;
      if (!p || it.job.status !== 'running') return;
      it.pendingProgress = null;
      it.lastProgressAt = now();
      patch(it, { progress: p.fraction, ...(p.note === undefined ? {} : { note: p.note }) });
      updateProgressBar();
    };
    const wait = it.lastProgressAt + PROGRESS_INTERVAL_MS - now();
    if (wait <= 0) flush();
    else if (!it.progressTimer) it.progressTimer = setTimeout(flush, wait);
  };

  const start = async (it: Internal) => {
    const lane = it.job.lane;
    running[lane].add(it.job.id);
    transition(it, 'running', { startedAt: now(), progress: null });
    let engines = deps.engines();
    try {
      if (it.needsEngine) {
        const lo = await deps.libreoffice?.available();
        if (!lo)
          throw new ConvertError('engine-missing', 'LibreOffice is required for this conversion.');
        engines = { ...engines, soffice: lo.soffice, loProfileDir: lo.profileDir };
      }
      const dest = destinationFor(it.job.spec.outputDir, it.job.spec.inputs);
      it.stagingDir = await deps.staging.create(it.job.id, dest);
    } catch (err) {
      const e = err instanceof ConvertError ? err : new ConvertError('internal', String(err));
      running[lane].delete(it.job.id);
      fail(it, e.code, e.message);
      schedule();
      checkDrained();
      return;
    }
    if (it.cancelRequested) {
      await finishRun(it, { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } });
      return;
    }
    const first = it.job.spec.inputs[0];
    const message: RunMessage = {
      type: 'run',
      jobId: it.job.id,
      converterId: it.job.converterId,
      request: {
        op: it.job.spec.op,
        inputs: it.job.spec.inputs,
        to: it.job.spec.to,
        options: it.job.spec.options,
        stagingDir: it.stagingDir,
        baseName: outputStem(it.job.spec.op, basename(first?.path ?? 'output')),
      },
      engines,
    };
    let settled = false;
    it.handle = deps.pool.run(lane, message, {
      onProgress: (fraction, note) => onProgress(it, fraction, note),
      onLog: (line) => {
        it.log.push(line);
        if (it.log.length > LOG_LINES) it.log.splice(0, it.log.length - LOG_LINES);
      },
      onResult: (result) => {
        if (settled) return;
        settled = true;
        void finishRun(it, result);
      },
    });
  };

  const schedule = () => {
    for (const lane of ['light', 'heavy', 'office'] as const) {
      const max = limit(lane);
      for (const id of queued[lane]) {
        if (running[lane].size >= max) break;
        const it = jobs.get(id);
        if (it) void start(it);
      }
    }
    updateProgressBar();
  };

  const makeJob = async (spec: JobSpec): Promise<Internal> => {
    const formats = spec.inputs.map((i) => i.format);
    const r = deps.registry.resolve(spec.op, formats, spec.to);
    const fields = r.descriptor.options(r.resolved);
    const v = validateOptions(fields, spec.options);
    if (!v.ok) {
      throw new ConvertError(
        'unsupported-route',
        `Invalid options: ${Object.entries(v.errors)
          .map(([k, e]) => `${k}: ${e}`)
          .join('; ')}`,
      );
    }
    let inputBytes = 0;
    for (const input of spec.inputs) {
      try {
        inputBytes += await deps.statBytes(input.path);
      } catch {
        throw new ConvertError(
          'input-unreadable',
          `The file ${basename(input.path)} could not be read.`,
        );
      }
    }
    if (formats.length === 1 && formats[0]) {
      deps.rememberOptions?.(routeKey(spec.op, formats[0], spec.to), v.values);
    }
    return {
      job: {
        id: deps.newId(),
        spec: { ...structuredClone(spec), options: v.values },
        converterId: r.descriptor.id,
        lane: r.lane,
        status: 'queued',
        progress: null,
        inputBytes,
        outputs: [],
        warnings: [],
        createdAt: now(),
      },
      log: [],
      handle: null,
      stagingDir: null,
      cancelRequested: false,
      lastProgressAt: Number.NEGATIVE_INFINITY,
      pendingProgress: null,
      progressTimer: null,
      needsEngine: r.needsEngine,
    };
  };

  const enqueue = async (specs: JobSpec[]): Promise<EnqueueResult> => {
    const ids: string[] = [];
    const rejected: EnqueueResult['rejected'] = [];
    const created: Internal[] = [];
    for (let index = 0; index < specs.length; index++) {
      try {
        created.push(await makeJob(specs[index] as JobSpec));
      } catch (err) {
        const e = err instanceof ConvertError ? err : new ConvertError('internal', String(err));
        rejected.push({ index, code: e.code, message: e.message });
      }
    }
    let needInstall = false;
    for (const it of created) {
      jobs.set(it.job.id, it);
      order.push(it.job.id);
      queued[it.job.lane].add(it.job.id);
      unfinished++;
      ids.push(it.job.id);
      deps.emit({ type: 'added', job: structuredClone(it.job) });
    }
    for (const it of created) {
      if (!it.needsEngine) continue;
      const lo = await deps.libreoffice?.available();
      if (!lo && it.job.status === 'queued') {
        transition(it, 'waiting-engine');
        needInstall = true;
      }
    }
    if (needInstall && !engineAsked) {
      engineAsked = true;
      deps.libreoffice?.requestInstall();
    }
    schedule();
    return { ids, rejected };
  };

  const cancelOne = (it: Internal) => {
    switch (it.job.status) {
      case 'queued':
      case 'waiting-engine':
        transition(it, 'cancelled');
        break;
      case 'running':
        if (it.cancelRequested) return;
        it.cancelRequested = true;
        it.handle?.cancel();
        break;
      default:
        break;
    }
  };

  return {
    enqueue,
    cancel(ids) {
      const targets = ids === 'all' ? [...order] : ids;
      for (const id of targets) {
        const it = jobs.get(id);
        if (it) cancelOne(it);
      }
      checkDrained();
    },
    async retry(ids) {
      const specs: JobSpec[] = [];
      for (const id of ids) {
        const it = jobs.get(id);
        if (it && FINISHED_STATUSES.includes(it.job.status))
          specs.push(structuredClone(it.job.spec));
      }
      return (await enqueue(specs)).ids;
    },
    clearFinished() {
      const removed: string[] = [];
      const kept: string[] = [];
      for (const id of order) {
        const it = jobs.get(id);
        if (it && FINISHED_STATUSES.includes(it.job.status)) removed.push(id);
        else kept.push(id);
      }
      order = kept;
      for (const id of removed) {
        jobs.delete(id);
        deps.emit({ type: 'removed', id });
      }
    },
    list: () => order.map((id) => structuredClone(jobs.get(id)?.job as Job)),
    get: (id) => {
      const j = jobs.get(id)?.job;
      return j ? structuredClone(j) : undefined;
    },
    knownPaths() {
      const out = new Set<string>();
      for (const it of jobs.values()) {
        for (const i of it.job.spec.inputs) out.add(i.path);
        for (const o of it.job.outputs) out.add(o.path);
      }
      return out;
    },
    engineInstalled() {
      engineAsked = false;
      for (const id of order) {
        const it = jobs.get(id);
        if (it?.job.status === 'waiting-engine') transition(it, 'queued');
      }
      // Jobs that waited were added before any that are already queued: restore that order.
      for (const lane of Object.values(queued)) lane.clear();
      for (const id of order) {
        const it = jobs.get(id);
        if (it?.job.status === 'queued') queued[it.job.lane].add(id);
      }
      schedule();
    },
    engineDeclined() {
      engineAsked = false;
      for (const id of order) {
        const it = jobs.get(id);
        if (it?.job.status === 'waiting-engine')
          fail(it, 'engine-missing', 'LibreOffice is required.');
      }
      checkDrained();
    },
    shutdown(timeoutMs = 5000) {
      if (unfinished === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        drainWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
        for (const id of [...order]) {
          const it = jobs.get(id);
          if (it) cancelOne(it);
        }
        checkDrained();
      });
    },
    activeCount: () => unfinished,
  };
}
