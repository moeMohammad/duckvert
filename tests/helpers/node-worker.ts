import { type ChildProcess, fork } from 'node:child_process';
import { join } from 'node:path';
import type { WorkerProcess } from '../../src/main/queue/worker-pool.ts';
import { REPO_ROOT } from './paths.ts';

const SCRIPT = join(REPO_ROOT, 'tests', 'helpers', 'node-worker-main.ts');

/** `fork` for createWorkerPool that starts real Node worker processes. */
export function nodeWorkerFork(env: Record<string, string> = {}) {
  const children: ChildProcess[] = [];
  const forkWorker = (): WorkerProcess => {
    const child = fork(SCRIPT, [], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
    });
    children.push(child);
    child.stderr?.resume();
    return {
      get pid() {
        return child.pid;
      },
      postMessage: (m) => {
        if (child.connected) child.send(m as never);
      },
      onMessage: (l) => child.on('message', l),
      onExit: (l) => child.on('exit', (code, signal) => l(code ?? (signal ? 128 : 1))),
      kill: () => {
        child.kill('SIGKILL');
      },
    };
  };
  return { fork: forkWorker, children };
}
