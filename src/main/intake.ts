// Files that arrive from outside the window: the command line, a second launch (the
// right-click entry starts one process per file on Windows) and macOS "open-file". Paths are
// gathered for 300 ms after the last one, inspected once, and sent to the renderer as one
// batch; until the renderer says it is ready, batches are held.
import { isAbsolute, resolve } from 'node:path';
import type { InspectResult } from '../shared/ipc.ts';

export const INTAKE_DELAY_MS = 300;
/** A steady stream of launches still produces a batch at least this often. */
export const INTAKE_MAX_WAIT_MS = 2000;

/**
 * Paths in an argument list. Flags (anything starting with `-`, which includes Chromium's own
 * switches and macOS `-psn_…`) are dropped, as is the executable; in a development run
 * (`electron <app> …`) the first non-flag argument is the app and is dropped too. Relative
 * paths resolve against `cwd`, the folder the launching process was started in.
 */
export function pathsFromArgv(
  argv: readonly string[],
  o: { cwd: string; defaultApp: boolean },
): string[] {
  const out: string[] = [];
  let appSkipped = !o.defaultApp;
  for (const arg of argv.slice(1)) {
    if (arg === '' || arg.startsWith('-')) continue;
    if (!appSkipped) {
      appSkipped = true;
      continue;
    }
    out.push(isAbsolute(arg) ? arg : resolve(o.cwd, arg));
  }
  return out;
}

export interface IntakeDeps {
  inspect(paths: string[]): Promise<InspectResult>;
  /** Send a batch to the renderer (and bring the window forward). */
  deliver(result: InspectResult): void;
  delayMs?: number;
  maxWaitMs?: number;
  now?(): number;
  log?(message: string, data?: unknown): void;
}

export function createIntake(deps: IntakeDeps) {
  const delay = deps.delayMs ?? INTAKE_DELAY_MS;
  const maxWait = deps.maxWaitMs ?? INTAKE_MAX_WAIT_MS;
  const now = deps.now ?? Date.now;
  let pending: string[] = [];
  let seen = new Set<string>();
  let firstAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ready = false;
  const held: InspectResult[] = [];
  let inFlight: Promise<void> = Promise.resolve();

  const flush = () => {
    timer = null;
    const batch = pending;
    pending = [];
    seen = new Set();
    if (batch.length === 0) return;
    inFlight = inFlight.then(async () => {
      try {
        const result = await deps.inspect(batch);
        if (ready) deps.deliver(result);
        else held.push(result);
      } catch (err) {
        deps.log?.('intake: inspecting files failed', err);
      }
    });
  };

  return {
    add(paths: readonly string[]): void {
      let added = false;
      for (const p of paths) {
        if (seen.has(p)) continue;
        seen.add(p);
        pending.push(p);
        added = true;
      }
      if (!added) return;
      if (timer === null) firstAt = now();
      else clearTimeout(timer);
      const wait = Math.max(0, Math.min(delay, firstAt + maxWait - now()));
      timer = setTimeout(flush, wait);
    },
    /** The renderer can take files now: deliver everything held, then deliver directly. */
    ready(): void {
      ready = true;
      for (const r of held.splice(0)) deps.deliver(r);
    },
    /** For a reloading renderer: hold batches again until it signals. */
    notReady(): void {
      ready = false;
    },
    /** Resolves when every batch gathered so far has been inspected (tests). */
    async settled(): Promise<void> {
      if (timer !== null) {
        clearTimeout(timer);
        flush();
      }
      await inFlight;
    },
  };
}

export type Intake = ReturnType<typeof createIntake>;

/**
 * Single-instance start: the first process starts the app; any later one hands its arguments
 * to the first (Electron's "second-instance" event) and quits before making a window.
 */
export function startOrHandOver(o: { lock(): boolean; quit(): void; start(): void }): boolean {
  if (!o.lock()) {
    o.quit();
    return false;
  }
  o.start();
  return true;
}
