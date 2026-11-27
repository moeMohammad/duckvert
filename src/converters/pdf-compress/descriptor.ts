import { compressFields } from '../../shared/option-presets.ts';
import type { ConverterDescriptor } from '../types.ts';

/** CONVERSIONS.md section 4. */
export const PDF_LEVELS = {
  light: { dpi: 150, quality: 80 },
  balanced: { dpi: 120, quality: 65 },
  strong: { dpi: 96, quality: 50 },
} as const;

export type PdfLevel = keyof typeof PDF_LEVELS;

export const pdfCompressDescriptor: ConverterDescriptor = {
  id: 'pdf-compress',
  lane: 'light',
  routes: [{ op: 'compress', from: ['pdf'], to: [], arity: 'one-to-one' }],
  options: () => compressFields(),
};
