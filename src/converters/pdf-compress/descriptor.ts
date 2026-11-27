import { compressFields } from '../../shared/option-presets.ts';
import type { Level } from '../lib/compress-levels.ts';
import type { ConverterDescriptor } from '../types.ts';

export type PdfLevel = Level;

export const pdfCompressDescriptor: ConverterDescriptor = {
  id: 'pdf-compress',
  lane: 'light',
  routes: [{ op: 'compress', from: ['pdf'], to: [], arity: 'one-to-one' }],
  options: () => compressFields(),
};
