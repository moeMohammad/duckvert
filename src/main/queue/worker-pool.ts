// One worker process per running job, reused within a lane and stopped after a minute idle.
// Main never trusts a worker: messages are shape-checked, and a worker that does not answer a
// cancel within 2 seconds is killed together with every engine PID it reported.

import type { PageSetup, RunMessage, WorkerResult, WorkerToMain } from '../../converters/types.ts';
import type { Lane } from '../../shared/jobs.ts';
import { checkPrintCall } from '../host/print-call.ts';

export interface WorkerProcess {
  readonly pid: number | undefined;
  postMessage(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export interface RunCallbacks {
  onProgress(fraction: number | null, note?: string): void;
  onLog(line: string): void;
  onResult(result: WorkerResult): void;
}

export interface RunHandle {
  cancel(): void;
}

export interface Host {
  printToPdf(
    htmlPath: string,
    outPath: string,
    page: PageSetup,
    folders: readonly string[],
  ): Promise<void>;
}

export interface PoolOptions {
  fork(lane: Lane): WorkerProcess;
  killTree(pid: number): void;
  host?: Host;
  log?: {
    warn(message: string, data?: unknown): void;
    info?(message: string, data?: unknown): void;
  };
  idleMs?: number;
  readyTimeoutMs?: number;
  cancelTimeoutMs?: number;
}

export interface WorkerPool {
  run(lane: Lane, message: RunMessage, callbacks: RunCallbacks): RunHandle;
  /** Number of live worker processes, for tests and diagnostics. */
  size(): number;
  shutdown(): void;
}

interface Slot {
  proc: WorkerProcess;
  lane: Lane;
  ready: boolean;
  dead: boolean;
  /** Told to cancel: it exits after answering, so it must not take another job. */
  retiring: boolean;
  job: ActiveJob | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  readyTimer: ReturnType<typeof setTimeout> | null;
}

interface ActiveJob {
  message: RunMessage;
  callbacks: RunCallbacks;
  pids: Set<number>;
  settled: boolean;
  dispatched: boolean;
  cancelTimer: ReturnType<typeof setTimeout> | null;
}

export const IDLE_MS = 60_000;
export const READY_TIMEOUT_MS = 10_000;
export const CANCEL_TIMEOUT_MS = 2_000;

function isWorkerMessage(m: unknown): m is WorkerToMain {
  if (typeof m !== 'object' || m === null) return false;
  const msg = m as Record<string, unknown>;
  switch (msg.type) {
    case 'ready':
      return true;
    case 'spawned':
      return typeof msg.jobId === 'string' && Number.isInteger(msg.pid) && (msg.pid as number) > 1;
    case 'progress':
      return (
        typeof msg.jobId === 'string' && (msg.fraction === null || typeof msg.fraction === 'number')
      );
    case 'log':
      return typeof msg.jobId === 'string' && typeof msg.line === 'string';
    case 'host-call':
      return (
        typeof msg.callId === 'number' && typeof msg.method === 'string' && Array.isArray(msg.args)
      );
    case 'result':
      if (typeof msg.jobId !== 'string' || typeof msg.ok !== 'boolean') return false;
      if (msg.ok) return Array.isArray(msg.outputs) && Array.isArray(msg.warnings);
      return typeof msg.error === 'object' && msg.error !== null;
    default:
      return false;
  }
}

export function createWorkerPool(options: PoolOptions): WorkerPool {
  const idleMs = options.idleMs ?? IDLE_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS;
  const slots = new Set<Slot>();

  const settle = (slot: Slot, job: ActiveJob, result: WorkerResult) => {
    if (job.settled) return;
    job.settled = true;
    if (job.cancelTimer) clearTimeout(job.cancelTimer);
    if (slot.job === job) slot.job = null;
    job.callbacks.onResult(result);
    if (slot.retiring) destroy(slot);
    else if (!slot.dead && slot.ready) armIdle(slot);
  };

  const armIdle = (slot: Slot) => {
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.idleTimer = setTimeout(() => destroy(slot), idleMs);
  };

  const destroy = (slot: Slot) => {
    if (slot.dead) return;
    slot.dead = true;
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    if (slot.readyTimer) clearTimeout(slot.readyTimer);
    slots.delete(slot);
    try {
      slot.proc.kill();
    } catch {
      // Already gone.
    }
  };

  const dispatch = (slot: Slot) => {
    const job = slot.job;
    if (!job || job.dispatched || !slot.ready || job.settled) return;
    job.dispatched = true;
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.proc.postMessage(job.message);
  };

  const onMessage = (slot: Slot, raw: unknown) => {
    if (!isWorkerMessage(raw)) {
      options.log?.warn('ignored a malformed message from a worker');
      return;
    }
    const msg = raw;
    if (msg.type === 'ready') {
      if (slot.ready) return;
      slot.ready = true;
      if (slot.readyTimer) clearTimeout(slot.readyTimer);
      slot.readyTimer = null;
      if (slot.job) dispatch(slot);
      else armIdle(slot);
      return;
    }
    if (msg.type === 'host-call') {
      const reply = (ok: boolean, error?: string) =>
        slot.proc.postMessage({
          type: 'host-result',
          callId: msg.callId,
          ok,
          ...(error ? { error } : {}),
        });
      if (msg.method !== 'printToPdf' || !options.host) {
        reply(false, `Unknown host method ${msg.method}`);
        return;
      }
      const call = checkPrintCall(msg.args, slot.job?.message.request ?? null);
      if (!call.ok) {
        options.log?.warn('refused a print call', { error: call.error });
        reply(false, call.error);
        return;
      }
      options.host.printToPdf(call.htmlPath, call.outPath, call.page, call.folders).then(
        () => reply(true),
        (err: unknown) => reply(false, err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    const job = slot.job;
    if (!job || job.message.jobId !== msg.jobId || job.settled) return;
    switch (msg.type) {
      case 'spawned':
        job.pids.add(msg.pid);
        return;
      case 'progress':
        job.callbacks.onProgress(msg.fraction, msg.note);
        return;
      case 'log':
        job.callbacks.onLog(msg.line);
        return;
      case 'result': {
        const { type: _t, jobId: _j, ...result } = msg;
        settle(slot, job, result as WorkerResult);
        return;
      }
    }
  };

  const spawnSlot = (lane: Lane): Slot => {
    const proc = options.fork(lane);
    const slot: Slot = {
      proc,
      lane,
      ready: false,
      dead: false,
      retiring: false,
      job: null,
      idleTimer: null,
      readyTimer: null,
    };
    slots.add(slot);
    proc.onMessage((m) => onMessage(slot, m));
    proc.onExit((code) => {
      const job = slot.job;
      slot.dead = true;
      if (slot.idleTimer) clearTimeout(slot.idleTimer);
      if (slot.readyTimer) clearTimeout(slot.readyTimer);
      slots.delete(slot);
      if (job && !job.settled) {
        for (const pid of job.pids) options.killTree(pid);
        job.callbacks.onLog(`The worker process exited with code ${code}.`);
        settle(slot, job, {
          ok: false,
          error: {
            code: 'internal',
            message: `The conversion process stopped unexpectedly (exit code ${code}).`,
          },
        });
      }
    });
    slot.readyTimer = setTimeout(() => {
      if (slot.ready) return;
      const job = slot.job;
      slot.retiring = true;
      if (job)
        settle(slot, job, {
          ok: false,
          error: { code: 'internal', message: 'The conversion process did not start.' },
        });
      destroy(slot);
    }, readyTimeoutMs);
    return slot;
  };

  return {
    run(lane, message, callbacks) {
      let slot = [...slots].find(
        (s) => s.lane === lane && !s.dead && !s.retiring && s.job === null,
      );
      if (!slot) slot = spawnSlot(lane);
      const job: ActiveJob = {
        message,
        callbacks,
        pids: new Set(),
        settled: false,
        dispatched: false,
        cancelTimer: null,
      };
      slot.job = job;
      if (slot.idleTimer) clearTimeout(slot.idleTimer);
      dispatch(slot);
      const owner = slot;
      return {
        cancel() {
          if (job.settled) return;
          if (!job.dispatched) {
            // Not started yet: nothing to stop in the worker, which stays available.
            settle(owner, job, { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } });
            return;
          }
          owner.retiring = true;
          owner.proc.postMessage({ type: 'cancel', jobId: message.jobId });
          job.cancelTimer = setTimeout(() => {
            if (job.settled) return;
            for (const pid of job.pids) options.killTree(pid);
            // Settling first marks the job done, so the exit that follows the kill is not a crash.
            settle(owner, job, { ok: false, error: { code: 'cancelled', message: 'Cancelled.' } });
            destroy(owner);
          }, cancelTimeoutMs);
        },
      };
    },
    size: () => slots.size,
    shutdown() {
      for (const slot of [...slots]) {
        if (slot.job) for (const pid of slot.job.pids) options.killTree(pid);
        destroy(slot);
      }
    },
  };
}
