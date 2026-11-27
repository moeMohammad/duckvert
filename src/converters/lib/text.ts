// Text input for the data and markup converters.
import type { Warning } from '../../shared/jobs.ts';

/** UTF-8 (byte-order mark removed); anything else is read as Latin-1 with a warning. */
export function decodeText(bytes: Uint8Array, warnings: Warning[]): string {
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start));
  } catch {
    warnings.push({
      code: 'encoding-not-utf8',
      message:
        'The file is not UTF-8 text; it was read as Latin-1 (Western European). Check accented characters.',
    });
    return new TextDecoder('latin1').decode(bytes);
  }
}
