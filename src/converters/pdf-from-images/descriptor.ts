import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor } from '../types.ts';

export const IMAGES_FOR_PDF = [
  'png',
  'jpg',
  'webp',
  'avif',
  'gif',
  'tiff',
  'bmp',
  'heic',
  'svg',
  'ico',
];

const FIELDS: OptionField[] = [
  {
    key: 'pageSize',
    label: 'Page size',
    kind: 'enum',
    choices: [
      { value: 'fit', label: 'Fit the image' },
      { value: 'a4', label: 'A4' },
      { value: 'letter', label: 'Letter' },
    ],
    default: 'fit',
  },
  {
    key: 'orientation',
    label: 'Orientation',
    kind: 'enum',
    choices: [
      { value: 'auto', label: 'Automatic' },
      { value: 'portrait', label: 'Portrait' },
      { value: 'landscape', label: 'Landscape' },
    ],
    default: 'auto',
    showIf: { key: 'pageSize', equals: ['a4', 'letter'] },
  },
  {
    key: 'marginMm',
    label: 'Margin',
    kind: 'number',
    min: 0,
    max: 50,
    step: 1,
    unit: 'mm',
    default: 0,
  },
  {
    key: 'quality',
    label: 'Image quality (non-JPEG images)',
    kind: 'number',
    min: 1,
    max: 100,
    step: 1,
    default: 90,
    help: 'JPEG photos are embedded unchanged.',
  },
];

export const pdfFromImagesDescriptor: ConverterDescriptor = {
  id: 'pdf-from-images',
  lane: 'light',
  routes: [
    { op: 'convert', from: IMAGES_FOR_PDF, to: ['pdf'], arity: 'one-to-one' },
    { op: 'merge', from: IMAGES_FOR_PDF, to: ['pdf'], arity: 'many-to-one', minInputs: 2 },
  ],
  options: () => FIELDS,
};
