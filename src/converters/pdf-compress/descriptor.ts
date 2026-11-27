import { compressFields } from '../../shared/option-presets.ts';
import type { ConverterDescriptor } from '../types.ts';

export const pdfCompressDescriptor: ConverterDescriptor = {
  id: 'pdf-compress',
  lane: 'light',
  routes: [{ op: 'compress', from: ['pdf'], to: [], arity: 'one-to-one' }],
  options: () => compressFields(),
};
