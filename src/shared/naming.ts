import type { Op } from './jobs.ts';

// Output names and collision suffixes. Pure: the commit code in main supplies the directory
// listing and reserves the chosen name with an exclusive create.

export interface NameRules {
  windows: boolean;
  caseInsensitive: boolean;
}

// The common limit for one path segment. Linux and macOS count UTF-8 bytes; Windows counts
// UTF-16 units, which is never more than the UTF-8 byte count, so one byte limit covers all.
export const MAX_NAME_BYTES = 255;

// The stem keeps at least this many bytes; an extension that would leave less is treated as
// part of the stem and shortened with it.
const MIN_STEM_BYTES = 16;

const FALLBACK_NAME = 'file';

const WINDOWS_FORBIDDEN = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);

// Windows also reserves COM0/LPT0 and the superscript-digit forms; CONIN$/CONOUT$ are
// reserved on recent versions. A needless '_' is harmless, a missed one is not.
const WINDOWS_RESERVED = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'CONIN$',
  'CONOUT$',
  ...[...'0123456789¹²³'].flatMap((d) => [`COM${d}`, `LPT${d}`]),
]);

const OP_SUFFIX: Record<Op, string> = {
  convert: '',
  compress: '-compressed',
  merge: '-merged',
  split: '',
};

const encoder = new TextEncoder();

export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

export function splitName(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { stem: fileName, ext: '' };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot + 1) };
}

export function outputStem(op: Op, firstInputName: string): string {
  return splitName(firstInputName).stem + OP_SUFFIX[op];
}

export function singleOutputName(
  op: Op,
  firstInputName: string,
  ext: string,
  rules: NameRules,
): string {
  return composeName(splitName(firstInputName).stem, OP_SUFFIX[op], ext, rules);
}

export function multiOutputNames(stem: string, ext: string, count: number): string[] {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`output count must be a non-negative integer, got ${count}`);
  }
  const width = Math.max(3, String(count).length);
  // Only the byte limit needs enforcing here: the stem is a name already chosen for the
  // folder, and a '-001' suffix cannot create a reserved name or a trailing dot.
  const neutral: NameRules = { windows: false, caseInsensitive: false };
  const names: string[] = [];
  for (let i = 1; i <= count; i++) {
    names.push(composeName(stem, `-${String(i).padStart(width, '0')}`, ext, neutral));
  }
  return names;
}

export function sanitizeSegment(name: string, rules: NameRules): string {
  const cleaned = rules.windows ? trimTrailingDotsAndSpaces(name) : name;
  const { stem, ext } = splitForReassembly(cleaned);
  return composeName(stem, '', ext, rules);
}

export function nameKey(name: string, rules: NameRules): string {
  const normalized = name.normalize('NFC');
  return rules.caseInsensitive ? normalized.toLowerCase() : normalized;
}

export function pickFreeName(
  desired: string,
  existing: Iterable<string>,
  rules: NameRules,
  kind: 'file' | 'folder' = 'file',
): string {
  const taken = new Set<string>();
  for (const name of existing) taken.add(nameKey(name, rules));

  const first = sanitizeSegment(desired, rules);
  if (!taken.has(nameKey(first, rules))) return first;

  // A folder name is never split at a dot: 'archive.tar' becomes 'archive.tar (1)'.
  const { stem, ext } = kind === 'folder' ? { stem: first, ext: '' } : splitForReassembly(first);
  // Each candidate has a distinct suffix that composeName always keeps, so this ends after
  // at most taken.size + 1 tries.
  for (let n = 1; ; n++) {
    const candidate = composeName(stem, ` (${n})`, ext, rules);
    if (!taken.has(nameKey(candidate, rules))) return candidate;
  }
}

export function fileSystemRules(platform: string): NameRules {
  if (platform === 'win32') return { windows: true, caseInsensitive: true };
  if (platform === 'darwin') return { windows: false, caseInsensitive: true };
  return { windows: false, caseInsensitive: false };
}

// Like splitName, but a name with no usable extension keeps every character ('name.' stays
// 'name.'), so sanitizing a valid name leaves it unchanged.
function splitForReassembly(name: string): { stem: string; ext: string } {
  const parts = splitName(name);
  return parts.ext === '' ? { stem: name, ext: '' } : parts;
}

// Builds `${stem}${suffix}.${ext}` as a valid single path segment of at most MAX_NAME_BYTES,
// shortening only the stem so the suffix and extension survive.
function composeName(stem: string, suffix: string, rawExt: string, rules: NameRules): string {
  let base = replaceUnsafe(stem, rules) || FALLBACK_NAME;
  let ext = replaceUnsafe(rawExt, rules);
  if (rules.windows) ext = trimTrailingDotsAndSpaces(ext);

  let dotExt = ext === '' ? '' : `.${ext}`;
  if (utf8Length(suffix + dotExt) > MAX_NAME_BYTES - MIN_STEM_BYTES) {
    base += dotExt;
    ext = '';
    dotExt = '';
  }
  if (rules.windows) base = avoidReservedName(base, suffix);

  const budget = MAX_NAME_BYTES - utf8Length(suffix + dotExt);
  base = truncateUtf8(base, Math.max(0, budget));
  let name = base + suffix + dotExt;
  if (rules.windows) name = trimTrailingDotsAndSpaces(name);
  if (utf8Length(name) > MAX_NAME_BYTES) name = truncateUtf8(name, MAX_NAME_BYTES);
  // Only reachable from a stem like '.', '..' or ' . ': the fallback stem cannot recurse again.
  if (name === '' || name === '.' || name === '..') {
    return composeName(FALLBACK_NAME, suffix, rawExt, rules);
  }
  return name;
}

function replaceUnsafe(text: string, rules: NameRules): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const unsafe =
      ch === '/' ||
      ch === '\\' ||
      code === 0 ||
      (rules.windows && (code < 0x20 || WINDOWS_FORBIDDEN.has(ch)));
    out += unsafe ? '_' : ch;
  }
  return out;
}

function trimTrailingDotsAndSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '.' || text[end - 1] === ' ')) end--;
  return text.slice(0, end);
}

// Windows treats a name as the device when the part before the first dot (ignoring trailing
// spaces) is reserved, so 'CON.tar.gz' is reserved too. The '_' goes after that part.
function avoidReservedName(base: string, suffix: string): string {
  const dot = base.indexOf('.');
  const firstPart = dot === -1 ? base + suffix : base.slice(0, dot);
  if (!WINDOWS_RESERVED.has(firstPart.trimEnd().toUpperCase())) return base;
  return dot === -1 ? `${base}_` : `${base.slice(0, dot)}_${base.slice(dot)}`;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (utf8Length(text) <= maxBytes) return text;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // A lone surrogate is encoded as U+FFFD, three bytes, the same as TextEncoder counts it.
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}
