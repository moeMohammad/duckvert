// The only module allowed to start processes (hard rule 2). Used by runners in the worker
// and by main, so it must stay pure Node: no Electron, no conversion libraries.
import { type ChildProcess, spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import { basename, win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ConvertError, type ErrorCode } from '../../shared/jobs.ts';

export const STDERR_TAIL_LINES = 200;
/** Longer stderr lines are cut, so output with no newlines cannot grow memory. */
export const STDERR_MAX_LINE_CHARS = 4096;
export const STDOUT_CAPTURE_LIMIT = 16 * 1024 * 1024;
/** How long to wait for 'close' after a kill, or after exit while a grandchild holds a pipe. */
export const KILL_GRACE_MS = 2000;
const MESSAGE_TAIL_LINES = 5;

export interface RunOptions {
  /** Abort kills the whole process tree and rejects with `cancelled`. */
  signal?: AbortSignal;
  /** Expiry kills the whole process tree and rejects with `timeout`. */
  timeoutMs?: number;
  cwd?: string;
  /** Merged over `cleanEnv(process.env)`; `undefined` deletes a variable. */
  env?: Record<string, string | undefined>;
  /** Called synchronously right after spawn, before any output is read. */
  onSpawn?(pid: number): void;
  /** Decoded UTF-8 chunks; callers split lines themselves. */
  onStdout?(text: string): void;
  /** Complete stderr lines (split on `\n`, `\r\n` and bare `\r`). */
  onStderrLine?(line: string): void;
  /** Keep stdout in the result, up to `maxStdoutBytes`. */
  captureStdout?: boolean;
  /** Default `STDOUT_CAPTURE_LIMIT`. Output past it is dropped and `stdoutTruncated` set. */
  maxStdoutBytes?: number;
  /** Exit codes that count as success. Default `[0]`. */
  allowExitCodes?: number[];
  /** Code for a failing exit that `mapEngineError` does not recognise. Default `engine-failed`. */
  errorCode?: ErrorCode;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stdoutTruncated: boolean;
  /** The last `STDERR_TAIL_LINES` stderr lines. */
  stderrTail: string[];
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/**
 * Options for `child_process.spawn`. A shell is never used: file names are untrusted. On
 * POSIX the child leads its own process group so the whole tree can be killed at once.
 */
export function spawnOptionsFor(
  platform: NodeJS.Platform,
  extra: { cwd?: string; env?: Record<string, string> } = {},
): SpawnOptions {
  const options: SpawnOptions = {
    shell: false,
    // stdin is closed so an engine that prompts reads EOF instead of hanging.
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: platform !== 'win32',
    windowsHide: true,
  };
  if (extra.cwd !== undefined) options.cwd = extra.cwd;
  if (extra.env !== undefined) options.env = extra.env;
  return options;
}

/**
 * The parent environment minus variables that change how a child behaves. Electron sets
 * `ELECTRON_RUN_AS_NODE` and friends for its own helpers, and `NODE_OPTIONS` would be picked
 * up by any Node-based child. Windows variable names are case-insensitive, hence the
 * upper-casing.
 */
export function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper.startsWith('ELECTRON_') || upper.startsWith('NODE_')) continue;
    out[key] = value;
  }
  return out;
}

export function mergeEnv(
  base: Record<string, string>,
  overrides: Record<string, string | undefined> | undefined,
  platform: NodeJS.Platform,
): Record<string, string> {
  const out = { ...base };
  if (overrides === undefined) return out;
  for (const [key, value] of Object.entries(overrides)) {
    if (platform === 'win32') {
      // Avoid passing both `Path` and `PATH`; which one wins would be undefined.
      const upper = key.toUpperCase();
      for (const existing of Object.keys(out)) {
        if (existing.toUpperCase() === upper) delete out[existing];
      }
    } else {
      delete out[key];
    }
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const ERROR_PATTERNS: readonly { pattern: RegExp; code: ErrorCode }[] = [
  { pattern: /No space left on device|\bENOSPC\b/, code: 'disk-full' },
  {
    pattern: /Permission denied|Operation not permitted|\bEACCES\b|\bEPERM\b/,
    code: 'permission-denied',
  },
  {
    pattern:
      /Invalid data found when processing input|moov atom not found|Error opening input[^\n]*Invalid argument/,
    code: 'input-corrupt',
  },
  // Listed so a caller's fallback (for example `input-corrupt`) cannot mislabel a build
  // that lacks the codec.
  { pattern: /Unknown encoder|Encoder not found/, code: 'engine-failed' },
];

/** Maps well-known engine stderr to an error code; earlier patterns win. */
export function mapEngineError(stderrLines: string[], fallback: ErrorCode): ErrorCode {
  for (const { pattern, code } of ERROR_PATTERNS) {
    if (stderrLines.some((line) => pattern.test(line))) return code;
  }
  return fallback;
}

/**
 * The command that kills a process tree on Windows, or null where `process.kill` on the
 * process group does it. taskkill is named by absolute path because Windows searches the
 * current folder before PATH.
 */
export function killTreeArgs(
  pid: number,
  platform: NodeJS.Platform,
  systemRoot: string | undefined = process.env.SystemRoot,
): { command: string; args: string[] } | null {
  if (platform !== 'win32') return null;
  const command = systemRoot ? win32.join(systemRoot, 'System32', 'taskkill.exe') : 'taskkill.exe';
  return { command, args: ['/PID', String(pid), '/T', '/F'] };
}

/** Kills `pid` and everything it started. Never throws; a process already gone is fine. */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): void {
  // kill(-0) signals our own group and kill(-1) every process we may signal.
  if (!Number.isInteger(pid) || pid <= 1) return;
  const windows = killTreeArgs(pid, platform);
  if (windows) {
    try {
      const killer = nodeSpawn(windows.command, windows.args, {
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {});
    } catch {
      // Nothing more can be done from here; main tree-kills again if the worker hangs.
    }
    return;
  }
  try {
    // Children are spawned detached, so `pid` is also their process group id. SIGKILL
    // straight away: engines that ignore SIGTERM would otherwise outlive the cancel.
    process.kill(-pid, 'SIGKILL');
  } catch (err) {
    if (errnoCode(err) === 'ESRCH') return;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone, or not ours to kill.
    }
  }
}

/**
 * Starts a program that outlives this process (the update installer), with no window, no pipes
 * and no shell. Returns once it has started; rejects if it could not be started at all.
 */
export function spawnDetached(
  command: string,
  args: string[],
  spawnFn: SpawnFn = nodeSpawn as unknown as SpawnFn,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnFn(command, args, {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: cleanEnv(process.env),
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export function run(command: string, args: string[], options?: RunOptions): Promise<RunResult> {
  return runWith(nodeSpawn, command, args, options);
}

/** `run` with an injectable spawn function, so tests can see the options it receives. */
export function runWith(
  spawnFn: SpawnFn,
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    const name = basename(command);
    const { signal } = options;
    if (signal?.aborted) {
      reject(new ConvertError('cancelled', `${name} was cancelled before it started`));
      return;
    }

    const platform = process.platform;
    const env = mergeEnv(cleanEnv(process.env), options.env, platform);
    let child: ChildProcess;
    try {
      child = spawnFn(command, [...args], spawnOptionsFor(platform, { cwd: options.cwd, env }));
    } catch (err) {
      reject(spawnError(name, err));
      return;
    }
    const pid = child.pid;

    const allowed = options.allowExitCodes ?? [0];
    const maxStdout = options.maxStdoutBytes ?? STDOUT_CAPTURE_LIMIT;
    const tail: string[] = [];
    const stdoutParts: string[] = [];
    let stdoutBytes = 0;
    let stdoutTruncated = false;
    let settled = false;
    let stopReason: Error | null = null;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let limitTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const stderrLines = createLineSplitter(STDERR_MAX_LINE_CHARS, (line) => {
      tail.push(line);
      if (tail.length > STDERR_TAIL_LINES) tail.shift();
      if (options.onStderrLine) guard(() => options.onStderrLine?.(line));
    });

    const cleanup = (): void => {
      settled = true;
      clearTimeout(limitTimer);
      clearTimeout(graceTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: Error): void => {
      if (settled) return;
      cleanup();
      reject(err);
    };
    const destroyStreams = (): void => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    };

    // After a kill the promise settles on 'close', or after the grace period if a
    // grandchild that escaped the kill still holds a pipe open.
    const stop = (reason: Error): void => {
      if (settled || stopReason) return;
      stopReason = reason;
      if (pid !== undefined) killTree(pid, platform);
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        destroyStreams();
        fail(reason);
      }, KILL_GRACE_MS);
    };

    // A throwing callback must not leave the child running or the promise pending.
    function guard(fn: () => void): void {
      try {
        fn();
      } catch (err) {
        stop(err instanceof Error ? err : new Error(String(err)));
      }
    }

    function onAbort(): void {
      stop(new ConvertError('cancelled', `${name} was cancelled`));
    }

    const finish = (): void => {
      if (settled) return;
      const rest = stdoutDecoder.end();
      if (rest) handleStdoutText(rest);
      stderrLines.push(stderrDecoder.end());
      stderrLines.flush();
      if (stopReason) {
        fail(stopReason);
        return;
      }
      if (exitCode !== null && allowed.includes(exitCode)) {
        cleanup();
        resolve({
          code: exitCode,
          stdout: stdoutParts.join(''),
          stdoutTruncated,
          stderrTail: [...tail],
        });
        return;
      }
      const code = mapEngineError(tail, options.errorCode ?? 'engine-failed');
      fail(new ConvertError(code, failureMessage(name, exitCode, exitSignal, tail)));
    };

    function handleStdoutText(text: string): void {
      if (options.onStdout) guard(() => options.onStdout?.(text));
    }

    child.on('error', (err) => {
      if (settled) return;
      if (stopReason) {
        fail(stopReason);
        return;
      }
      // Other 'error' events (a failed kill or IPC send) do not apply: kills go through
      // killTree and there is no IPC channel. Only a failed start ends the run here.
      if (pid === undefined || isSpawnFailure(err)) fail(spawnError(name, err));
    });

    if (pid !== undefined && options.onSpawn) {
      const onSpawn = options.onSpawn;
      guard(() => onSpawn(pid));
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      if (options.captureStdout && !stdoutTruncated) {
        if (stdoutBytes + chunk.length > maxStdout) {
          stdoutTruncated = true;
        } else {
          stdoutBytes += chunk.length;
        }
      }
      const text = stdoutDecoder.write(chunk);
      if (options.captureStdout && !stdoutTruncated) stdoutParts.push(text);
      if (text) handleStdoutText(text);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return;
      stderrLines.push(stderrDecoder.write(chunk));
    });

    child.on('exit', (code, sig) => {
      exitCode = code;
      exitSignal = sig;
      if (settled || stopReason) return;
      // 'close' waits for every pipe to close; a grandchild that inherited one could hold
      // it open long after the engine exited.
      graceTimer = setTimeout(() => {
        destroyStreams();
        finish();
      }, KILL_GRACE_MS);
    });

    child.on('close', (code, sig) => {
      if (exitCode === null && exitSignal === null) {
        exitCode = code;
        exitSignal = sig;
      }
      finish();
    });

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      const ms = options.timeoutMs;
      limitTimer = setTimeout(() => {
        stop(new ConvertError('timeout', `${name} did not finish within ${formatSeconds(ms)}`));
      }, ms);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface LineSplitter {
  push(text: string): void;
  flush(): void;
}

/**
 * Splits text into lines on `\n`, `\r\n` or a bare `\r` (ffmpeg redraws its status line
 * with `\r`). A line longer than `maxChars` keeps its start and drops the rest.
 */
function createLineSplitter(maxChars: number, onLine: (line: string) => void): LineSplitter {
  let partial = '';
  let cut = false;
  let endedWithCR = false;

  const append = (piece: string): void => {
    const room = maxChars - partial.length;
    if (piece.length > room) {
      cut = true;
      if (room > 0) partial += piece.slice(0, room);
    } else {
      partial += piece;
    }
  };
  const emit = (): void => {
    const line = cut ? `${partial} […]` : partial;
    partial = '';
    cut = false;
    if (line !== '') onLine(line);
  };

  return {
    push(text) {
      if (text === '') return;
      // A `\r\n` split across two chunks is one line break, not two.
      const body = endedWithCR && text.startsWith('\n') ? text.slice(1) : text;
      endedWithCR = text.endsWith('\r');
      const pieces = body.split(/\r\n|\r|\n/);
      for (let i = 0; i < pieces.length - 1; i++) {
        append(pieces[i] ?? '');
        emit();
      }
      append(pieces[pieces.length - 1] ?? '');
    },
    flush() {
      emit();
    },
  };
}

function failureMessage(
  name: string,
  code: number | null,
  sig: NodeJS.Signals | null,
  tail: string[],
): string {
  const how = code !== null ? `exited with code ${code}` : `was stopped by ${sig ?? 'a signal'}`;
  const last = tail.slice(-MESSAGE_TAIL_LINES);
  return last.length > 0 ? `${name} ${how}:\n${last.join('\n')}` : `${name} ${how}`;
}

function spawnError(name: string, err: unknown): Error {
  const code = errnoCode(err);
  if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR') {
    return new ConvertError('engine-missing', `${name} could not be started (${code})`);
  }
  if (code !== undefined) {
    return new ConvertError('engine-failed', `${name} could not be started (${code})`);
  }
  // Not an OS error, so a bad argument from our own code: leave it to become `internal`.
  return err instanceof Error ? err : new Error(String(err));
}

function isSpawnFailure(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('syscall' in err)) return false;
  return typeof err.syscall === 'string' && err.syscall.startsWith('spawn');
}

function errnoCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  return typeof err.code === 'string' ? err.code : undefined;
}

function formatSeconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`;
}
