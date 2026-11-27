import type { Category } from './formats.ts';

/** One input file as main sees it after detection (IMPLEMENTATION.md section 14). */
export interface FileInfo {
  path: string;
  name: string;
  bytes: number;
  /** Format ID from the catalogue, or `null` when the file is unsupported. */
  format: string | null;
  category: Category | null;
  /** Shown on the file row, e.g. 'Content is PNG, but the extension says .jpg'. */
  note?: string;
  /** Why the file is unsupported, in plain language. Set only when `format` is `null`. */
  reason?: string;
}
