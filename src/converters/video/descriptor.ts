import { AUDIO_WRITE, audioFields, VIDEO_READ, VIDEO_WRITE } from '../../shared/media-options.ts';
import { compressFields, maxBytesField } from '../../shared/option-presets.ts';
import type { OptionField } from '../../shared/options.ts';
import type { ConverterDescriptor } from '../types.ts';

export const VIDEO_COMPRESS = ['mp4', 'mkv', 'webm', 'mov'];

const CODECS: Record<string, { value: string; label: string }[]> = {
  mp4: [
    { value: 'h264', label: 'H.264 (most compatible)' },
    { value: 'hevc', label: 'H.265 (smaller)' },
    { value: 'av1', label: 'AV1 (smallest, slow)' },
  ],
  mkv: [
    { value: 'h264', label: 'H.264 (most compatible)' },
    { value: 'hevc', label: 'H.265 (smaller)' },
    { value: 'vp9', label: 'VP9' },
    { value: 'av1', label: 'AV1 (smallest, slow)' },
  ],
  webm: [
    { value: 'vp9', label: 'VP9' },
    { value: 'av1', label: 'AV1 (smaller, slow)' },
  ],
  mov: [
    { value: 'h264', label: 'H.264 (most compatible)' },
    { value: 'hevc', label: 'H.265 (smaller)' },
  ],
  avi: [
    { value: 'mpeg4', label: 'MPEG-4 Part 2' },
    { value: 'h264', label: 'H.264' },
  ],
};

const DEFAULT_AUDIO_KBPS: Record<string, number> = {
  mp4: 160,
  mkv: 160,
  webm: 128,
  mov: 160,
  avi: 192,
};

export function videoFields(to: string): OptionField[] {
  const codecs = CODECS[to] ?? [];
  return [
    {
      key: 'codec',
      label: 'Video codec',
      kind: 'enum',
      choices: codecs,
      default: codecs[0]?.value ?? 'h264',
    },
    {
      key: 'quality',
      label: 'Quality',
      kind: 'enum',
      choices: [
        { value: 'high', label: 'High' },
        { value: 'balanced', label: 'Balanced' },
        { value: 'small', label: 'Small' },
        { value: 'custom', label: 'Custom' },
      ],
      default: 'balanced',
    },
    {
      key: 'crf',
      label: 'Quality value (CRF, lower is better)',
      kind: 'number',
      min: 0,
      max: 63,
      step: 1,
      default: 23,
      showIf: { key: 'quality', equals: 'custom' },
    },
    {
      key: 'resolution',
      label: 'Resolution',
      kind: 'enum',
      choices: [
        { value: 'keep', label: 'Keep' },
        ...['2160', '1440', '1080', '720', '480', '360'].map((h) => ({ value: h, label: `${h}p` })),
      ],
      default: 'keep',
      help: 'Never enlarges a smaller video.',
    },
    {
      key: 'fps',
      label: 'Frame rate',
      kind: 'enum',
      choices: [
        { value: 'keep', label: 'Keep' },
        ...['60', '30', '24', '15'].map((r) => ({ value: r, label: `${r} fps` })),
      ],
      default: 'keep',
    },
    {
      key: 'speed',
      label: 'Encoder speed',
      kind: 'enum',
      choices: [
        { value: 'faster', label: 'Faster' },
        { value: 'balanced', label: 'Balanced' },
        { value: 'slower', label: 'Slower (smaller file)' },
      ],
      default: 'balanced',
    },
    { key: 'removeAudio', label: 'Remove audio', kind: 'boolean', default: false },
    {
      key: 'audioBitrate',
      label: 'Audio bitrate',
      kind: 'number',
      min: 64,
      max: 320,
      step: 8,
      unit: 'kbps',
      default: DEFAULT_AUDIO_KBPS[to] ?? 160,
      showIf: { key: 'removeAudio', equals: false },
    },
    {
      key: 'copy',
      label: 'Copy streams when possible',
      kind: 'boolean',
      default: true,
      help: 'Much faster and lossless when the codecs already fit the new container.',
    },
    maxBytesField(),
  ];
}

export const videoDescriptor: ConverterDescriptor = {
  id: 'video',
  lane: 'heavy',
  routes: [
    { op: 'convert', from: VIDEO_READ, to: VIDEO_WRITE, arity: 'one-to-one' },
    { op: 'convert', from: VIDEO_READ, to: AUDIO_WRITE, arity: 'one-to-one' },
    { op: 'compress', from: VIDEO_COMPRESS, to: [], arity: 'one-to-one' },
  ],
  options(route): OptionField[] {
    if (route.op === 'compress') return compressFields();
    if (AUDIO_WRITE.includes(route.to)) return audioFields(route.to);
    return videoFields(route.to);
  },
};
