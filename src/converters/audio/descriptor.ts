import { AUDIO_READ, AUDIO_WRITE, audioFields, LOSSY_AUDIO } from '../../shared/media-options.ts';
import { compressFields, LEVELS } from '../../shared/option-presets.ts';
import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor } from '../types.ts';

export const AUDIO_COMPRESS = [...LOSSY_AUDIO, 'flac'];

export const audioDescriptor: ConverterDescriptor = {
  id: 'audio',
  lane: 'light',
  routes: [
    { op: 'convert', from: AUDIO_READ, to: AUDIO_WRITE, arity: 'one-to-one' },
    { op: 'compress', from: AUDIO_COMPRESS, to: [], arity: 'one-to-one' },
  ],
  options(route): OptionField[] {
    if (route.op === 'compress') {
      if (route.to === 'flac') {
        return [
          {
            key: 'level',
            label: 'Level',
            kind: 'enum',
            choices: LEVELS,
            default: 'balanced',
            help: 'FLAC is lossless: every level uses the strongest compression.',
          },
        ];
      }
      return compressFields();
    }
    return audioFields(route.to);
  },
};
