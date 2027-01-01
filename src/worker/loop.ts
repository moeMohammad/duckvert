// The worker's message loop, separate from process wiring so it can be tested in-process.
// One job at a time; cancel aborts the signal (which kills engine process trees), replies
// 'cancelled' and exits.
import { stat } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type {
  ConverterRunner,
  MainToWorker,
  PageSetup,
  PdfPreviewData,
  RunContext,
  RunMessage,
  WorkerResult,
  WorkerToMain,
} from '../converters/types.ts';
import { ConvertError } from '../shared/jobs.ts';

export interface LoopDeps {
  runners: readonly ConverterRunner[];
  post(message: WorkerToMain): void;
  exit(code: number): void;
  preview?(path: string, page: number): Promise<PdfPreviewData>;
}

export interface WorkerLoop {
  handle(message: unknown): void;
  /** Resolves when the current job (if any) has settled. */
  idle(): Promise<void>;
  /** Main is gone: abort the job (killing its engines) and exit without posting. */
  orphaned(): void;
}

function inside(dir: string, file: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return (
    rel !== '' &&
    !rel.startsWith(`..${sep}`) &&
    rel !== '..' &&
    !rel.startsWith('/') &&
    !/^[A-Za-z]:/.test(rel)
  );
}

/** A runner's outputs must be non-empty files inside its staging folder. */
export async function checkOutputs(
  stagingDir: string,
  outputs: string[],
  allowEmpty = false,
): Promise<void> {
  for (const out of outputs) {
    if (!inside(stagingDir, out))
      throw new ConvertError('internal', `Output outside the staging folder: ${out}`);
    let size: number;
    try {
      size = (await stat(out)).size;
    } catch {
      throw new ConvertError(
        'internal',
        `The converter reported an output that does not exist: ${out}`,
      );
    }
    if (size === 0 && !allowEmpty)
      throw new ConvertError('internal', `The converter produced an empty file: ${out}`);
  }
}

/** Every input must still exist and hold data; an empty file never reaches an engine. */
export async function checkInputs(inputs: { path: string }[]): Promise<void> {
  for (const path of new Set(inputs.map((i) => i.path))) {
    let size: number;
    try {
      size = (await stat(path)).size;
    } catch {
      throw new ConvertError(
        'input-unreadable',
        'The file could not be read. It may have been moved or deleted.',
        path,
      );
    }
    if (size === 0) throw new ConvertError('input-corrupt', 'The file is empty.', path);
  }
}

function toFailure(err: unknown): WorkerResult {
  if (err instanceof ConvertError)
    return {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.file === undefined ? {} : { file: err.file }),
      },
    };
  const message = err instanceof Error ? err.message : String(err);
  // Runners write their results with node:fs, whose errors carry the system's code.
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return { ok: false, error: { code: 'disk-full', message } };
  return { ok: false, error: { code: 'internal', message } };
}

export function createWorkerLoop(deps: LoopDeps): WorkerLoop {
  let active: { jobId: string; controller: AbortController; done: Promise<void> } | null = null;
  let nextCallId = 1;
  const pendingHost = new Map<number, { resolve(): void; reject(err: Error): void }>();

  const host: RunContext['host'] = {
    printToPdf(htmlPath: string, outPath: string, page: PageSetup) {
      const callId = nextCallId++;
      return new Promise<void>((resolveCall, rejectCall) => {
        pendingHost.set(callId, { resolve: resolveCall, reject: rejectCall });
        deps.post({
          type: 'host-call',
          callId,
          method: 'printToPdf',
          args: [htmlPath, outPath, page],
        });
      });
    },
  };

  const start = (msg: RunMessage) => {
    const runner = deps.runners.find((r) => r.id === msg.converterId);
    const controller = new AbortController();
    const { jobId } = msg;
    const ctx: RunContext = {
      signal: controller.signal,
      progress: (fraction, note) =>
        deps.post({ type: 'progress', jobId, fraction, ...(note === undefined ? {} : { note }) }),
      log: (line) => deps.post({ type: 'log', jobId, line }),
      spawned: (pid) => deps.post({ type: 'spawned', jobId, pid }),
      engines: msg.engines,
      host,
    };
    const work = async (): Promise<WorkerResult> => {
      if (!runner) {
        return {
          ok: false,
          error: { code: 'unsupported-route', message: `No converter named ${msg.converterId}.` },
        };
      }
      try {
        await checkInputs(msg.request.inputs);
        // A cancel that arrived while the inputs were being checked must not start the engine.
        if (controller.signal.aborted)
          return { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } };
        const r = await runner.run(msg.request, ctx);
        if (controller.signal.aborted)
          return { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } };
        await checkOutputs(msg.request.stagingDir, r.outputs, r.allowEmpty === true);
        if (r.outputs.length === 0 && !r.skipped) {
          throw new ConvertError('internal', 'The converter finished without producing a file.');
        }
        return {
          ok: true,
          outputs: r.outputs,
          warnings: r.warnings,
          ...(r.skipped ? { skipped: r.skipped } : {}),
          ...(r.keepNames ? { keepNames: true } : {}),
        };
      } catch (err) {
        if (controller.signal.aborted)
          return { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } };
        return toFailure(err);
      }
    };
    const done = work().then((result) => {
      if (active?.jobId !== jobId) return;
      active = null;
      if (!controller.signal.aborted) deps.post({ type: 'result', jobId, ...result });
    });
    active = { jobId, controller, done };
  };

  return {
    /**
     * Main is gone (killed or crashed): stop the job, which kills its engine process trees, and
     * leave. Nobody is listening any more, so nothing is posted. Without this a worker finished
     * its file first, and on Windows held the dead app's single-instance lock meanwhile.
     */
    orphaned() {
      active?.controller.abort();
      active = null;
      for (const pending of pendingHost.values()) pending.reject(new ConvertError('cancelled'));
      pendingHost.clear();
      setTimeout(() => deps.exit(1), 50);
    },
    handle(raw) {
      if (typeof raw !== 'object' || raw === null) return;
      const msg = raw as MainToWorker;
      switch (msg.type) {
        case 'run': {
          if (active) {
            deps.post({
              type: 'result',
              jobId: msg.jobId,
              ok: false,
              error: { code: 'internal', message: 'The worker is already running a job.' },
            });
            return;
          }
          start(msg);
          return;
        }
        case 'cancel': {
          if (!active || active.jobId !== msg.jobId) return;
          const { jobId, controller } = active;
          active = null;
          controller.abort();
          for (const pending of pendingHost.values()) pending.reject(new ConvertError('cancelled'));
          pendingHost.clear();
          deps.post({
            type: 'result',
            jobId,
            ok: false,
            error: { code: 'cancelled', message: 'Cancelled.' },
          });
          // Give engine kills (already sent synchronously by abort) a moment, then leave.
          setTimeout(() => deps.exit(0), 50);
          return;
        }
        case 'preview': {
          const { id, path, page } = msg;
          const render = async () => {
            if (!deps.preview) throw new Error('No previews here.');
            await checkInputs([{ path }]);
            return deps.preview(path, page);
          };
          render().then(
            (data) => deps.post({ type: 'preview-result', id, ok: true, ...data }),
            // Whatever is wrong with the file is reported when it is merged.
            () => deps.post({ type: 'preview-result', id, ok: false }),
          );
          return;
        }
        case 'host-result': {
          const pending = pendingHost.get(msg.callId);
          if (!pending) return;
          pendingHost.delete(msg.callId);
          if (msg.ok) pending.resolve();
          else pending.reject(new ConvertError('engine-failed', msg.error ?? 'Printing failed.'));
          return;
        }
        default:
          return;
      }
    },
    idle: () => active?.done ?? Promise.resolve(),
  };
}

/** Whether process `pid` still exists (EPERM means it exists but belongs to someone else). */
export function parentAlive(
  pid: number,
  kill: (pid: number, signal: 0) => void = process.kill,
): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
