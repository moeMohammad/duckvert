import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor, ResolvedRoute } from '../types.ts';

export const MARGINS_MM: Record<string, number> = { none: 0, narrow: 10, normal: 20, wide: 30 };

/** Shared with CSV → PDF, which prints the same way. */
export const PAGE_SIZE_FIELD: OptionField = {
  key: 'pageSize',
  label: 'Page size',
  kind: 'enum',
  choices: [
    { value: 'A4', label: 'A4' },
    { value: 'Letter', label: 'Letter' },
    { value: 'Legal', label: 'Legal' },
    { value: 'A3', label: 'A3' },
    { value: 'A5', label: 'A5' },
  ],
  default: 'A4',
};

export const marginsField = (initial: 'narrow' | 'normal'): OptionField => ({
  key: 'margins',
  label: 'Margins',
  kind: 'enum',
  choices: [
    { value: 'none', label: 'None' },
    { value: 'narrow', label: 'Narrow (10 mm)' },
    { value: 'normal', label: 'Normal (20 mm)' },
    { value: 'wide', label: 'Wide (30 mm)' },
  ],
  default: initial,
});

export function markupFields(from: string, to: string): OptionField[] {
  const f: OptionField[] = [];
  if (to === 'pdf') {
    f.push(
      PAGE_SIZE_FIELD,
      marginsField('normal'),
      { key: 'landscape', label: 'Landscape', kind: 'boolean', default: false },
      { key: 'printBackground', label: 'Print backgrounds', kind: 'boolean', default: true },
    );
  }
  if (from === 'md') {
    f.push(
      {
        key: 'gfm',
        label: 'GitHub extensions',
        kind: 'boolean',
        default: true,
        help: 'Tables, task lists, strikethrough and bare links.',
      },
      { key: 'stylesheet', label: 'Built-in stylesheet', kind: 'boolean', default: true },
    );
  }
  return f;
}

const usesOffice = (route: ResolvedRoute) => route.to === 'docx';

export const markupDescriptor: ConverterDescriptor = {
  id: 'markup',
  lane: (route) => (usesOffice(route) ? 'office' : 'light'),
  needsEngine: usesOffice,
  routes: [
    { op: 'convert', from: ['md'], to: ['html', 'pdf', 'docx'], arity: 'one-to-one' },
    { op: 'convert', from: ['html'], to: ['pdf', 'docx'], arity: 'one-to-one' },
  ],
  options: (route) => markupFields(route.from[0] ?? '', route.to),
};
