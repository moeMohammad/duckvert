import type { ConverterDescriptor } from '../types.ts';

export const pdfMergeDescriptor: ConverterDescriptor = {
  id: 'pdf-merge',
  lane: 'light',
  routes: [{ op: 'merge', from: ['pdf'], to: ['pdf'], arity: 'many-to-one', minInputs: 2 }],
  options: () => [],
};
