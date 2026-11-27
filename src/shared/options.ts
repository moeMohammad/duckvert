// Option fields are declared by converters and rendered by one generic form. Main validates
// every submitted option set against the same declaration before a job is queued.
export type OptionValue = string | number | boolean | null;

type Base = {
  key: string;
  label: string;
  help?: string;
  showIf?: { key: string; equals: OptionValue | OptionValue[] };
};

export type EnumField = Base & {
  kind: 'enum';
  choices: { value: string; label: string }[];
  default: string;
};
export type NumberField = Base & {
  kind: 'number';
  min: number;
  max: number;
  step: number;
  unit?: string;
  default: number;
};
export type BooleanField = Base & { kind: 'boolean'; default: boolean };
/** Bytes; null = no limit. */
export type SizeField = Base & { kind: 'size'; default: number | null };
export type TextField = Base & {
  kind: 'text';
  pattern?: string;
  placeholder?: string;
  default: string;
};
export type ColorField = Base & { kind: 'color'; default: string };

export type OptionField =
  | EnumField
  | NumberField
  | BooleanField
  | SizeField
  | TextField
  | ColorField;

export type OptionValues = Record<string, OptionValue>;
export type OptionsResult =
  | { ok: true; values: OptionValues }
  | { ok: false; errors: Record<string, string> };

export const COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function defaultsOf(fields: readonly OptionField[]): OptionValues {
  const out: OptionValues = {};
  for (const f of fields) out[f.key] = f.default;
  return out;
}

/** Whether a field is shown, given the current values of the other fields. */
export function isVisible(field: OptionField, values: OptionValues): boolean {
  if (!field.showIf) return true;
  const actual = values[field.showIf.key];
  const expected = field.showIf.equals;
  return Array.isArray(expected) ? expected.includes(actual ?? null) : actual === expected;
}

function snap(value: number, f: NumberField): number {
  const clamped = Math.min(f.max, Math.max(f.min, value));
  if (f.step <= 0) return clamped;
  const steps = Math.round((clamped - f.min) / f.step);
  const snapped = f.min + steps * f.step;
  // Avoid 0.30000000000000004 for fractional steps.
  const decimals = (String(f.step).split('.')[1] ?? '').length;
  return Math.min(f.max, Number(snapped.toFixed(decimals)));
}

/** Check one value against its field. Returns the cleaned value or an error message. */
export function checkValue(
  f: OptionField,
  v: unknown,
): { ok: true; value: OptionValue } | { ok: false; error: string } {
  switch (f.kind) {
    case 'enum':
      return typeof v === 'string' && f.choices.some((c) => c.value === v)
        ? { ok: true, value: v }
        : { ok: false, error: 'Choose one of the listed values.' };
    case 'number':
      return typeof v === 'number' && Number.isFinite(v)
        ? { ok: true, value: snap(v, f) }
        : { ok: false, error: 'Enter a number.' };
    case 'boolean':
      return typeof v === 'boolean'
        ? { ok: true, value: v }
        : { ok: false, error: 'Must be on or off.' };
    case 'size':
      if (v === null) return { ok: true, value: null };
      return typeof v === 'number' && Number.isInteger(v) && v > 0 && Number.isSafeInteger(v)
        ? { ok: true, value: v }
        : { ok: false, error: 'Enter a size greater than zero.' };
    case 'text': {
      if (typeof v !== 'string') return { ok: false, error: 'Enter text.' };
      if (v.length > 10_000) return { ok: false, error: 'The text is too long.' };
      if (f.pattern !== undefined && !new RegExp(`^(?:${f.pattern})$`).test(v)) {
        return { ok: false, error: 'The value is not in the expected form.' };
      }
      return { ok: true, value: v };
    }
    case 'color':
      return typeof v === 'string' && COLOR_PATTERN.test(v)
        ? { ok: true, value: v.toLowerCase() }
        : { ok: false, error: 'Use a colour like #ffffff.' };
  }
}

/**
 * Unknown keys are rejected, missing keys get defaults, numbers are clamped and snapped, and
 * fields hidden by `showIf` are reset to their default whatever was sent.
 */
export function validateOptions(fields: readonly OptionField[], raw: unknown): OptionsResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: { _: 'Options must be a set of named values.' } };
  }
  const input = raw as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const key of Object.keys(input)) {
    if (!byKey.has(key)) errors[key] = `Unknown option "${key}".`;
  }
  const values: OptionValues = {};
  for (const f of fields) {
    if (!Object.hasOwn(input, f.key)) {
      values[f.key] = f.default;
      continue;
    }
    const r = checkValue(f, input[f.key]);
    if (r.ok) values[f.key] = r.value;
    else errors[f.key] = r.error;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  // Visibility is decided on the cleaned values; a hidden field always carries its default.
  for (const f of fields) {
    if (!isVisible(f, values)) values[f.key] = f.default;
  }
  return { ok: true, values };
}

/** Keep only visible fields' values (what the renderer sends). */
export function visibleValues(fields: readonly OptionField[], values: OptionValues): OptionValues {
  const out: OptionValues = {};
  for (const f of fields) {
    if (isVisible(f, values) && Object.hasOwn(values, f.key)) out[f.key] = values[f.key] ?? null;
  }
  return out;
}
