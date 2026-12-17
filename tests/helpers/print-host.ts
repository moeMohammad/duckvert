// Starts Electron on tests/helpers/print-host-main.mjs, so integration tests print with the
// app's real print window instead of a stand-in. One Electron per test process, started on
// first use; it holds the event loop open only while a print is in flight.
// Requests and answers travel over a local socket (a named pipe on Windows), not stdin:
// Electron's main process cannot read stdin on Windows, where it sees it closed at once.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { PageSetup } from '../../src/converters/types.ts';
import { HELPERS_DIR } from './paths.ts';

export interface TestPrintHost {
  printToPdf(
    htmlPath: string,
    outPath: string,
    page: PageSetup,
    folders: readonly string[],
  ): Promise<void>;
}

type Pending = { resolve(): void; reject(err: Error): void };

let shared: Promise<TestPrintHost> | null = null;

function socketPath(): string {
  const id = `duckvert-print-${process.pid}-${randomBytes(4).toString('hex')}`;
  // Short: macOS limits a Unix socket path to 104 bytes, and its temp folder is long.
  return process.platform === 'win32' ? `\\\\.\\pipe\\${id}` : join(tmpdir(), `${id}.sock`);
}

function start(env: NodeJS.ProcessEnv): Promise<TestPrintHost> {
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const address = socketPath();
  const server: Server = createServer();
  server.listen(address);
  const child: ChildProcess = spawn(electron, [join(HELPERS_DIR, 'print-host-main.mjs')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...env,
      ELECTRON_ENABLE_LOGGING: '',
      DUCKVERT_PRINT_SOCKET: address,
    },
  });
  let socket: Socket | null = null;
  const pending = new Map<number, Pending>();
  // Chromium logs display warnings on stderr; keep the tail for when the helper dies.
  let stderr = '';
  child.stderr?.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-4000);
  });
  let next = 1;
  const hold = (on: boolean) => {
    for (const h of [child, child.stdout, child.stderr, server, socket] as {
      ref?(): void;
      unref?(): void;
    }[])
      on ? h?.ref?.() : h?.unref?.();
  };
  process.on('exit', () => child.kill('SIGKILL'));
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    server.once('error', reject);
    child.once('exit', (code) => {
      const err = new Error(`the print helper exited with ${code}: ${stderr}`);
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      shared = null;
      server.close();
      reject(err);
    });
    // Chromium writes its own lines to stdout; keep the pipe drained.
    child.stdout?.resume();
    server.once('connection', (conn) => {
      socket = conn;
      server.close();
      createInterface({ input: conn }).on('line', (line) => onLine(conn, line));
    });
    const onLine = (conn: Socket, line: string) => {
      if (!line.startsWith('@@print ')) return;
      const m = JSON.parse(line.slice(8)) as {
        ready?: true;
        id?: number;
        ok?: boolean;
        error?: string;
      };
      if (m.ready) {
        hold(false);
        resolve({
          printToPdf(htmlPath, outPath, page, folders) {
            const id = next++;
            hold(true);
            return new Promise<void>((res, rej) => {
              pending.set(id, { resolve: res, reject: rej });
              conn.write(`${JSON.stringify({ id, htmlPath, outPath, page, folders })}\n`);
            });
          },
        });
        return;
      }
      const p = m.id === undefined ? undefined : pending.get(m.id);
      if (!p || m.id === undefined) return;
      pending.delete(m.id);
      if (pending.size === 0) hold(false);
      if (m.ok) p.resolve();
      else p.reject(new Error(m.error ?? 'print failed'));
    };
  });
}

/** The shared helper for this test process. */
export function testPrintHost(): Promise<TestPrintHost> {
  shared ??= start({});
  return shared;
}

/** A separate helper with its own settings (e.g. a short time limit). */
export function startTestPrintHost(env: NodeJS.ProcessEnv): Promise<TestPrintHost> {
  return start(env);
}
