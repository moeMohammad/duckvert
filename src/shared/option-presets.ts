// Option fields that several converters share, so the same control behaves the same everywhere.
import type { OptionField } from './options.ts';

export const LEVELS = [
  { value: 'light', label: 'Light' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'strong', label: 'Strong' },
];

export function maxBytesField(showIf?: OptionField['showIf']): OptionField {
  return {
    key: 'maxBytes',
    label: 'Max file size',
    kind: 'size',
    default: null,
    help: 'Quality, bitrate and if needed resolution are lowered to stay under this size.',
    ...(showIf ? { showIf } : {}),
  };
}

/** The Compress controls: a level, or a target given as a size or a percentage of the original. */
export function compressFields(): OptionField[] {
  return [
    {
      key: 'mode',
      label: 'Compress by',
      kind: 'enum',
      choices: [
        { value: 'level', label: 'Level' },
        { value: 'size', label: 'Target size' },
        { value: 'percent', label: 'Percentage of original' },
      ],
      default: 'level',
    },
    {
      key: 'level',
      label: 'Level',
      kind: 'enum',
      choices: LEVELS,
      default: 'balanced',
      showIf: { key: 'mode', equals: 'level' },
    },
    maxBytesField({ key: 'mode', equals: 'size' }),
    {
      key: 'percent',
      label: 'Percentage of original',
      kind: 'number',
      min: 5,
      max: 95,
      step: 5,
      unit: '%',
      default: 50,
      showIf: { key: 'mode', equals: 'percent' },
    },
  ];
}
