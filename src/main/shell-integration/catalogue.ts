// What the right-click entry and "Open With" offer: every format some route reads.
import { DESCRIPTORS } from '../../converters/descriptors.ts';
import { FORMATS } from '../../shared/formats.ts';

export const ENTRY_LABEL = 'Convert with Duckvert';

/** Format IDs that at least one route accepts as input. */
export function readableFormats(): string[] {
  const ids = new Set<string>();
  for (const d of DESCRIPTORS) for (const r of d.routes) for (const f of r.from) ids.add(f);
  return [...ids].filter((id) => Object.hasOwn(FORMATS, id)).sort();
}

/** Lower-case extensions without the dot, in catalogue order, no duplicates. */
export function readableExtensions(): string[] {
  const out = new Set<string>();
  for (const id of readableFormats())
    for (const e of FORMATS[id]?.extensions ?? []) out.add(e.toLowerCase());
  return [...out];
}

export function readableMimeTypes(): string[] {
  const out = new Set<string>();
  for (const id of readableFormats()) for (const m of FORMATS[id]?.mime ?? []) out.add(m);
  return [...out];
}
