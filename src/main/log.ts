// Small append-to-file logger with one size-based rotation. File contents are never logged:
// binary values are written as their length.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  readonly file: string;
}

export interface LoggerOptions {
  dir: string;
  name?: string;
  maxBytes?: number;
  now?: () => Date;
  /** Also print to stderr (development). */
  echo?: boolean;
}

export const LOG_MAX_BYTES = 5 * 1024 * 1024;

export function redactForLog(value: unknown, depth = 0): unknown {
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
  if (value instanceof ArrayBuffer) return `<${value.byteLength} bytes>`;
  if (value instanceof Error)
    return { name: value.name, message: value.message, stack: value.stack };
  if (depth > 6) return '…';
  if (Array.isArray(value)) return value.map((v) => redactForLog(v, depth + 1));
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactForLog(v, depth + 1);
    return out;
  }
  if (typeof value === 'bigint') return value.toString();
  return value;
}

export function formatLine(level: LogLevel, message: string, data: unknown, now: Date): string {
  let line = `${now.toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`;
  if (data !== undefined) {
    try {
      line += ` ${JSON.stringify(redactForLog(data))}`;
    } catch {
      line += ' [unserialisable]';
    }
  }
  return `${line.replace(/\r?\n/g, '\\n')}\n`;
}

export function createLogger(options: LoggerOptions): Logger {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
  const now = options.now ?? (() => new Date());
  const file = join(options.dir, `${options.name ?? 'main'}.log`);
  let size = -1;
  let broken = false;

  const write = (level: LogLevel, message: string, data?: unknown) => {
    const line = formatLine(level, message, data, now());
    if (options.echo) process.stderr.write(line);
    if (broken) return;
    try {
      if (size < 0) {
        mkdirSync(options.dir, { recursive: true });
        try {
          size = statSync(file).size;
        } catch {
          size = 0;
        }
      }
      const bytes = Buffer.byteLength(line);
      if (size > 0 && size + bytes > maxBytes) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, line);
      size += bytes;
    } catch {
      // An unwritable log folder must never take the app down; logging just stops.
      broken = true;
    }
  };

  return {
    file,
    debug: (m, d) => write('debug', m, d),
    info: (m, d) => write('info', m, d),
    warn: (m, d) => write('warn', m, d),
    error: (m, d) => write('error', m, d),
  };
}
