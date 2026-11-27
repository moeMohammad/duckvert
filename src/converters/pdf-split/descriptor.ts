import type { ConverterDescriptor } from '../types.ts';

export const pdfSplitDescriptor: ConverterDescriptor = {
  id: 'pdf-split',
  lane: 'light',
  routes: [{ op: 'split', from: ['pdf'], to: ['pdf'], arity: 'one-to-many' }],
  options: () => [
    {
      key: 'mode',
      label: 'Split',
      kind: 'enum',
      choices: [
        { value: 'ranges', label: 'By page ranges' },
        { value: 'every', label: 'Every N pages' },
        { value: 'single', label: 'One file per page' },
      ],
      default: 'single',
    },
    {
      key: 'ranges',
      label: 'Page ranges',
      kind: 'text',
      placeholder: '1-3, 7, 10-',
      default: '1-',
      showIf: { key: 'mode', equals: 'ranges' },
      help: 'Each range becomes one file. "10-" means page 10 to the end.',
    },
    {
      key: 'every',
      label: 'Pages per file',
      kind: 'number',
      min: 1,
      max: 10000,
      step: 1,
      default: 2,
      showIf: { key: 'mode', equals: 'every' },
    },
  ],
};
