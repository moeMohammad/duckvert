import { compressFields, maxBytesField } from '../../shared/option-presets.ts';
import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor, ResolvedRoute } from '../types.ts';

export const IMAGE_READ = [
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
export const IMAGE_WRITE = ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico'];
export const IMAGE_COMPRESS = ['jpg', 'webp', 'avif', 'png'];
/** Targets whose size can be steered (lossy, or made lossy by a palette). */
export const IMAGE_SIZED = ['jpg', 'webp', 'avif', 'png', 'gif'];
export const DEFAULT_ICO_SIZES = '16,24,32,48,64,128,256';

function convertOptions(from: string, to: string): OptionField[] {
  const f: OptionField[] = [];
  if (to === 'webp' || to === 'avif') {
    f.push({ key: 'lossless', label: 'Lossless', kind: 'boolean', default: false });
  }
  if (to === 'jpg' || to === 'webp' || to === 'avif') {
    f.push({
      key: 'quality',
      label: 'Quality',
      kind: 'number',
      min: 1,
      max: 100,
      step: 1,
      default: to === 'avif' ? 55 : 82,
      ...(to === 'jpg' ? {} : { showIf: { key: 'lossless', equals: false } }),
    });
  }
  if (to === 'png') {
    f.push({
      key: 'palette',
      label: 'Reduce to 256 colours',
      kind: 'boolean',
      default: false,
      help: 'Much smaller files for screenshots and graphics; photos may show banding.',
    });
  }
  f.push(
    {
      key: 'resize',
      label: 'Resize',
      kind: 'enum',
      choices: [
        { value: 'none', label: 'Keep size' },
        { value: 'box', label: 'Fit within width × height' },
        { value: 'percent', label: 'Percentage' },
      ],
      default: 'none',
    },
    {
      key: 'maxWidth',
      label: 'Max width',
      kind: 'number',
      min: 1,
      max: 20000,
      step: 1,
      unit: 'px',
      default: 1920,
      showIf: { key: 'resize', equals: 'box' },
    },
    {
      key: 'maxHeight',
      label: 'Max height',
      kind: 'number',
      min: 1,
      max: 20000,
      step: 1,
      unit: 'px',
      default: 1080,
      showIf: { key: 'resize', equals: 'box' },
    },
    {
      key: 'percent',
      label: 'Scale',
      kind: 'number',
      min: 1,
      max: 100,
      step: 1,
      unit: '%',
      default: 50,
      showIf: { key: 'resize', equals: 'percent' },
    },
  );
  if (to === 'jpg' || to === 'bmp') {
    f.push({
      key: 'background',
      label: 'Background for transparent areas',
      kind: 'color',
      default: '#ffffff',
    });
  }
  if (from === 'svg') {
    f.push({
      key: 'density',
      label: 'Rendering density',
      kind: 'number',
      min: 72,
      max: 600,
      step: 1,
      unit: 'DPI',
      default: 144,
    });
  }
  if (to === 'ico') {
    f.push(
      {
        key: 'icoSizes',
        label: 'Icon sizes',
        kind: 'text',
        pattern: '\\s*\\d{1,3}(\\s*,\\s*\\d{1,3})*\\s*',
        default: DEFAULT_ICO_SIZES,
        placeholder: DEFAULT_ICO_SIZES,
      },
      {
        key: 'icoUpscale',
        label: 'Enlarge for sizes bigger than the image',
        kind: 'boolean',
        default: false,
      },
    );
  }
  f.push({
    key: 'stripMetadata',
    label: 'Remove metadata (EXIF, GPS, XMP)',
    kind: 'boolean',
    default: false,
  });
  if (IMAGE_SIZED.includes(to)) f.push(maxBytesField());
  return f;
}

export const imageDescriptor: ConverterDescriptor = {
  id: 'image',
  lane: 'light',
  routes: [
    { op: 'convert', from: IMAGE_READ, to: IMAGE_WRITE, arity: 'one-to-one' },
    { op: 'compress', from: IMAGE_COMPRESS, to: [], arity: 'one-to-one' },
  ],
  options(route: ResolvedRoute): OptionField[] {
    const from = route.from[0] ?? '';
    if (route.op === 'compress') {
      return [
        ...compressFields(),
        {
          key: 'stripMetadata',
          label: 'Remove metadata (EXIF, GPS, XMP)',
          kind: 'boolean',
          default: true,
        },
      ];
    }
    return convertOptions(from, route.to);
  },
};
