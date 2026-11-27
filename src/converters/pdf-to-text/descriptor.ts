import type { ConverterDescriptor } from '../types.ts';

export const pdfToTextDescriptor: ConverterDescriptor = {
  id: 'pdf-to-text',
  lane: 'light',
  routes: [{ op: 'convert', from: ['pdf'], to: ['txt'], arity: 'one-to-one' }],
  options: () => [],
};
