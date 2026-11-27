// Option fields for audio targets, shared by the audio converter and video → audio.

import { maxBytesField } from './option-presets.ts';
import type { OptionField } from './options.ts';

export const AUDIO_DEFAULT_KBPS: Record<string, number> = {
  mp3: 192,
  m4a: 160,
  aac: 160,
  ogg: 160,
  opus: 128,
};
export const LOSSY_AUDIO = ['mp3', 'm4a', 'aac', 'ogg', 'opus'];
export const AUDIO_WRITE = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aiff'];
export const AUDIO_READ = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aiff', 'wma'];
export const VIDEO_READ = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'mpeg', '3gp', 'ts'];
export const VIDEO_WRITE = ['mp4', 'mkv', 'webm', 'mov', 'avi'];

export function audioFields(to: string): OptionField[] {
  const f: OptionField[] = [];
  if (LOSSY_AUDIO.includes(to)) {
    f.push({
      key: 'bitrate',
      label: 'Bitrate',
      kind: 'number',
      min: to === 'opus' ? 16 : 32,
      max: 320,
      step: 8,
      unit: 'kbps',
      default: AUDIO_DEFAULT_KBPS[to] ?? 160,
    });
  }
  f.push(
    {
      key: 'sampleRate',
      label: 'Sample rate',
      kind: 'enum',
      choices: [
        { value: 'keep', label: 'Keep' },
        { value: '48000', label: '48 kHz' },
        { value: '44100', label: '44.1 kHz' },
        { value: '22050', label: '22.05 kHz' },
      ],
      default: 'keep',
    },
    {
      key: 'channels',
      label: 'Channels',
      kind: 'enum',
      choices: [
        { value: 'keep', label: 'Keep' },
        { value: 'stereo', label: 'Stereo' },
        { value: 'mono', label: 'Mono' },
      ],
      default: 'keep',
    },
  );
  if (to === 'wav' || to === 'aiff' || to === 'flac') {
    f.push({
      key: 'bitDepth',
      label: 'Bit depth',
      kind: 'enum',
      choices: [
        { value: '16', label: '16-bit' },
        { value: '24', label: '24-bit' },
      ],
      default: '16',
    });
  }
  if (LOSSY_AUDIO.includes(to)) f.push(maxBytesField());
  return f;
}
