// An in-process stand-in for a worker process that speaks the worker protocol.
import type { RunMessage, WorkerToMain } from '../../src/converters/types.ts';
import type { WorkerProcess } from '../../src/main/queue/worker-pool.ts';

export type Behaviour =
  | 'succeed'
  | 'fail'
  | 'hang'
  | 'exit'
  | 'never-ready'
  | 'ignore-cancel'
  | 'skip'
  | ((run: RunMessage, worker: FakeWorker) => void);

export interface FakeWorker extends WorkerProcess {
  readonly id: number;
  readonly received: unknown[];
  killed: boolean;
  send(message: WorkerToMain | Record<string, unknown>): void;
  exit(code: number): void;
}

let nextPid = 50_000;

export function fakeWorkers(behaviour: Behaviour) {
  const workers: FakeWorker[] = [];
  const fork = (_lane: string): FakeWorker => {
    const b = behaviour;
    const messageListeners: ((m: unknown) => void)[] = [];
    const exitListeners: ((c: number) => void)[] = [];
    let exited = false;
    const w: FakeWorker = {
      id: workers.length,
      pid: nextPid++,
      received: [],
      killed: false,
      postMessage(message) {
        w.received.push(message);
        const m = message as { type: string; jobId?: string };
        if (m.type === 'run') queueMicrotask(() => onRun(message as RunMessage));
        if (m.type === 'cancel' && b !== 'ignore-cancel') {
          queueMicrotask(() => {
            w.send({
              type: 'result',
              jobId: m.jobId as string,
              ok: false,
              error: { code: 'cancelled', message: 'Cancelled.' },
            });
            w.exit(0);
          });
        }
      },
      onMessage(l) {
        messageListeners.push(l);
      },
      onExit(l) {
        exitListeners.push(l);
      },
      kill() {
        w.killed = true;
        w.exit(137);
      },
      send(message) {
        if (exited) return;
        for (const l of messageListeners) l(message);
      },
      exit(code) {
        if (exited) return;
        exited = true;
        for (const l of exitListeners) l(code);
      },
    };
    const onRun = (run: RunMessage) => {
      if (typeof b === 'function') {
        b(run, w);
        return;
      }
      switch (b) {
        case 'succeed':
          w.send({ type: 'progress', jobId: run.jobId, fraction: 0.5 });
          w.send({
            type: 'result',
            jobId: run.jobId,
            ok: true,
            outputs: [`${run.request.stagingDir}/out.${run.request.to}`],
            warnings: [],
          });
          return;
        case 'skip':
          w.send({
            type: 'result',
            jobId: run.jobId,
            ok: true,
            outputs: [],
            warnings: [],
            skipped: 'already-optimal',
          });
          return;
        case 'fail':
          w.send({
            type: 'result',
            jobId: run.jobId,
            ok: false,
            error: { code: 'engine-failed', message: 'boom' },
          });
          return;
        case 'exit':
          w.exit(3);
          return;
        default:
          return;
      }
    };
    if (b !== 'never-ready') queueMicrotask(() => w.send({ type: 'ready' }));
    workers.push(w);
    return w;
  };
  return { fork, workers };
}

/** Let queued microtasks and immediate callbacks run. */
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function settle(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await flush();
}
