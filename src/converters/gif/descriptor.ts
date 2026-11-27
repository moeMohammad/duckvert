import { VIDEO_READ } from '../../shared/media-options.ts';
import { compressFields, maxBytesField } from '../../shared/option-presets.ts';
import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor } from '../types.ts';

export const GIF_TO_VIDEO = ['mp4', 'webm', 'mov', 'mkv'];

export const gifDescriptor: ConverterDescriptor = {
  id: 'gif',
  lane: 'heavy',
  routes: [
    { op: 'convert', from: VIDEO_READ, to: ['gif'], arity: 'one-to-one' },
    { op: 'convert', from: ['gif'], to: GIF_TO_VIDEO, arity: 'one-to-one' },
    { op: 'compress', from: ['gif'], to: [], arity: 'one-to-one' },
  ],
  options(route): OptionField[] {
    if (route.op === 'compress') return compressFields();
    if (route.to === 'gif') {
      return [
        {
          key: 'fps',
          label: 'Frame rate',
          kind: 'number',
          min: 1,
          max: 50,
          step: 1,
          unit: 'fps',
          default: 12,
        },
        {
          key: 'width',
          label: 'Width',
          kind: 'number',
          min: 16,
          max: 1920,
          step: 1,
          unit: 'px',
          default: 480,
          help: 'Never enlarges.',
        },
        { key: 'loop', label: 'Loop forever', kind: 'boolean', default: true },
        maxBytesField(),
      ];
    }
    return [
      {
        key: 'quality',
        label: 'Quality',
        kind: 'enum',
        choices: [
          { value: 'high', label: 'High' },
          { value: 'balanced', label: 'Balanced' },
          { value: 'small', label: 'Small' },
        ],
        default: 'balanced',
      },
    ];
  },
};
