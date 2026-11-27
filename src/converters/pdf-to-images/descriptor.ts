import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor } from '../types.ts';

export const pdfToImagesDescriptor: ConverterDescriptor = {
  id: 'pdf-to-images',
  lane: 'light',
  routes: [{ op: 'convert', from: ['pdf'], to: ['png', 'jpg', 'webp'], arity: 'one-to-many' }],
  options(route): OptionField[] {
    const f: OptionField[] = [
      {
        key: 'dpi',
        label: 'Resolution',
        kind: 'number',
        min: 72,
        max: 600,
        step: 1,
        unit: 'DPI',
        default: 150,
      },
      {
        key: 'pages',
        label: 'Pages',
        kind: 'text',
        placeholder: 'All pages, or e.g. 1-3, 7',
        default: '',
      },
    ];
    if (route.to !== 'png')
      f.push({
        key: 'quality',
        label: 'Quality',
        kind: 'number',
        min: 1,
        max: 100,
        step: 1,
        default: 85,
      });
    return f;
  },
};
