import { type ChildProcess, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Whether a process with this PID still exists (zombies count as gone on POSIX). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  if (process.platform === 'linux') {
    try {
      // A zombie has exited; only its parent's bookkeeping remains.
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
      return state !== 'Z';
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Processes with `dir` on their command line that also pass `match`, as "pid command". Linux
 * only: elsewhere the list is always empty.
 */
export function processesFor(dir: string, match: (command: string) => boolean): string[] {
  if (process.platform !== 'linux') return [];
  const out: string[] = [];
  for (const pid of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
      if (command.includes(dir) && match(command)) out.push(`${pid} ${command.slice(0, 120)}`);
    } catch {
      // Gone.
    }
  }
  return out;
}

/** Poll until `fn` is true or the time runs out. Used only for real processes. */
export async function waitFor(fn: () => boolean, timeoutMs: number, stepMs = 25): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return fn();
}

/**
 * Kills a child and everything it started, and waits until the child has exited. On Windows a
 * launcher (soffice.exe, Electron) leaves its children running when only it is killed, and they
 * keep files and pipes open. Children spawned `detached` on POSIX are killed by process group.
 */
export async function killTreeAndWait(child: ChildProcess, timeoutMs = 10_000): Promise<void> {
  const exited =
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((r) => child.once('exit', () => r()));
  const pid = child.pid;
  if (pid) {
    if (process.platform === 'win32') {
      const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
  }
  await Promise.race([exited, new Promise((r) => setTimeout(r, timeoutMs))]);
}
