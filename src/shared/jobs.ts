import type { OptionValue } from './options.ts';

export type Op = 'convert' | 'compress' | 'merge' | 'split';
export type Arity = 'one-to-one' | 'many-to-one' | 'one-to-many';
export type Lane = 'light' | 'heavy' | 'office';

export const ERROR_CODES = [
  'unsupported-route',
  'input-unreadable',
  'input-corrupt',
  'encrypted-pdf',
  'shape-mismatch',
  'too-large',
  'engine-missing',
  'engine-failed',
  'timeout',
  'disk-full',
  'permission-denied',
  'cancelled',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const WARNING_CODES = [
  'target-size-missed',
  'skipped-existing',
  'first-frame-only',
  'first-page-only',
  'hdr-not-tone-mapped',
  'subtitles-dropped',
  'ico-size-skipped',
  'extra-columns',
  'used-nested-array',
  'large-integer-as-text',
  'encoding-not-utf8',
  'xml-names-sanitised',
  'images-left-out',
  'cell-errors',
  'formulas-not-calculated',
  'skipped-non-worksheet',
  'text-truncated',
  'no-text-layer',
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];

export interface Warning {
  code: WarningCode;
  message: string;
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

/** Expected failure of a conversion. Anything else thrown by a runner becomes `internal`. */
export class ConvertError extends Error {
  readonly code: ErrorCode;
  /** Path of the input that caused it, when the job has several. */
  readonly file: string | undefined;
  constructor(code: ErrorCode, message?: string, file?: string) {
    super(message ?? code);
    this.name = 'ConvertError';
    this.code = code;
    this.file = file;
  }
}

export interface JobInput {
  path: string;
  format: string;
  /**
   * Merge of PDFs only: the pages to take, in this order ("3, 1-2"). Absent = every page. The same
   * file may be listed more than once, so pages of several files can alternate.
   */
  pages?: string;
}

export interface JobSpec {
  op: Op;
  inputs: JobInput[];
  to: string;
  options: Record<string, OptionValue>;
  /** null = next to the first input */
  outputDir: string | null;
}

export type JobStatus = 'queued' | 'waiting-engine' | 'running' | 'done' | 'failed' | 'cancelled';

export const FINISHED_STATUSES: readonly JobStatus[] = ['done', 'failed', 'cancelled'];

export interface JobOutput {
  path: string;
  bytes: number;
}

export interface JobError {
  code: ErrorCode;
  message: string;
  /** Path of the input that caused the failure, when the converter knows which one it was. */
  file?: string;
  log: string[];
}

export interface Job {
  id: string;
  spec: JobSpec;
  converterId: string;
  lane: Lane;
  status: JobStatus;
  /** 0..1, null = indeterminate */
  progress: number | null;
  note?: string;
  inputBytes: number;
  outputs: JobOutput[];
  warnings: Warning[];
  skipped?: 'already-optimal';
  error?: JobError;
}

export type JobEvent =
  | { type: 'added'; job: Job }
  | { type: 'updated'; id: string; patch: Partial<Job> }
  | { type: 'removed'; id: string };
