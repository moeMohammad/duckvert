// Valid targets and option fields, computed from the same descriptors main uses.
import { DESCRIPTORS } from '../../../converters/descriptors.ts';
import { type ConverterDescriptor, expandRoute, routeMatches } from '../../../converters/types.ts';
import { FORMATS } from '../../../shared/formats.ts';
import type { Op } from '../../../shared/jobs.ts';
import {
  checkValue,
  defaultsOf,
  type OptionField,
  type OptionValues,
} from '../../../shared/options.ts';

export function targetsFor(
  op: Op,
  from: string,
  descriptors: readonly ConverterDescriptor[] = DESCRIPTORS,
): string[] {
  const out = new Set<string>();
  for (const d of descriptors) {
    for (const r of d.routes) {
      if (r.arity !== 'one-to-one' && r.arity !== 'one-to-many') continue;
      for (const e of expandRoute(r)) if (e.op === op && e.from === from) out.add(e.to);
    }
  }
  return [...out];
}

/** Targets valid for every one of `formats`; empty when they are not all of one category. */
export function commonTargets(op: Op, formats: readonly string[]): string[] {
  if (formats.length === 0) return [];
  const categories = new Set(formats.map((f) => FORMATS[f]?.category));
  if (categories.size !== 1) return [];
  const lists = [...new Set(formats)].map((f) => targetsFor(op, f));
  const [first = [], ...rest] = lists;
  return first.filter((t) => rest.every((l) => l.includes(t)));
}

export function descriptorFor(
  op: Op,
  from: readonly string[],
  to: string,
): ConverterDescriptor | undefined {
  return DESCRIPTORS.find((d) => d.routes.some((r) => routeMatches(r, op, from, to)));
}

export function fieldsFor(op: Op, from: readonly string[], to: string): OptionField[] {
  const d = descriptorFor(op, from, to);
  return d ? d.options({ op, from: [...from], to }) : [];
}

/** Defaults, overlaid with the last values used for this route where they are still valid. */
export function initialOptions(
  fields: readonly OptionField[],
  last: OptionValues | undefined,
): OptionValues {
  const values = defaultsOf(fields);
  if (!last) return values;
  for (const f of fields) {
    if (!Object.hasOwn(last, f.key)) continue;
    const one = checkValue(f, last[f.key]);
    if (one.ok) values[f.key] = one.value;
  }
  return values;
}

export function formatLabel(id: string | null): string {
  if (!id) return 'Unknown';
  return FORMATS[id]?.label ?? id.toUpperCase();
}
