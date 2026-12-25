// Pure builders for ffmpeg output arguments (CONVERSIONS.md sections 3–5). They return string
// arrays; running them is the runners' job. Every list is appended to ffmpegInputFor().
import type { Warning } from '../../shared/jobs.ts';
import type { MediaInfo } from './probe.ts';

export type VideoCodec = 'h264' | 'hevc' | 'vp9' | 'av1' | 'mpeg4';
export type Quality = 'high' | 'balanced' | 'small' | 'custom';
export type Speed = 'faster' | 'balanced' | 'slower';

export interface Container {
  muxer: string;
  codecs: VideoCodec[];
  defaultCodec: VideoCodec;
  audioCodec: 'aac' | 'opus' | 'mp3';
  audioKbps: number;
  copyVideo: string[] | 'any' | 'none';
  copyAudio: string[] | 'any' | 'none';
  faststart: boolean;
}

export const CONTAINERS: Record<string, Container> = {
  mp4: {
    muxer: 'mp4',
    codecs: ['h264', 'hevc', 'av1'],
    defaultCodec: 'h264',
    audioCodec: 'aac',
    audioKbps: 160,
    copyVideo: ['h264', 'hevc', 'av1'],
    copyAudio: ['aac', 'mp3'],
    faststart: true,
  },
  mkv: {
    muxer: 'matroska',
    codecs: ['h264', 'hevc', 'vp9', 'av1'],
    defaultCodec: 'h264',
    audioCodec: 'aac',
    audioKbps: 160,
    copyVideo: 'any',
    copyAudio: 'any',
    faststart: false,
  },
  webm: {
    muxer: 'webm',
    codecs: ['vp9', 'av1'],
    defaultCodec: 'vp9',
    audioCodec: 'opus',
    audioKbps: 128,
    copyVideo: ['vp8', 'vp9', 'av1'],
    copyAudio: ['opus', 'vorbis'],
    faststart: false,
  },
  mov: {
    muxer: 'mov',
    codecs: ['h264', 'hevc'],
    defaultCodec: 'h264',
    audioCodec: 'aac',
    audioKbps: 160,
    copyVideo: ['h264', 'hevc', 'av1'],
    copyAudio: ['aac', 'mp3', 'alac'],
    faststart: true,
  },
  avi: {
    muxer: 'avi',
    codecs: ['mpeg4', 'h264'],
    defaultCodec: 'mpeg4',
    audioCodec: 'mp3',
    audioKbps: 192,
    copyVideo: 'none',
    copyAudio: 'none',
    faststart: false,
  },
};

export const CODEC_LABELS: Record<VideoCodec, string> = {
  h264: 'H.264',
  hevc: 'H.265 (HEVC)',
  vp9: 'VP9',
  av1: 'AV1',
  mpeg4: 'MPEG-4 Part 2',
};

export const CRF: Record<VideoCodec, Record<Exclude<Quality, 'custom'>, number>> = {
  h264: { high: 19, balanced: 23, small: 28 },
  hevc: { high: 22, balanced: 26, small: 31 },
  vp9: { high: 26, balanced: 32, small: 38 },
  av1: { high: 26, balanced: 32, small: 40 },
  // mpeg4 has no CRF; these are -q:v values (2 best … 31 worst).
  mpeg4: { high: 3, balanced: 5, small: 8 },
};

export const CRF_RANGE: Record<VideoCodec, [number, number]> = {
  h264: [0, 51],
  hevc: [0, 51],
  vp9: [0, 63],
  av1: [0, 63],
  mpeg4: [2, 31],
};

export const RESOLUTIONS = [2160, 1440, 1080, 720, 480, 360] as const;

export interface VideoOptions {
  codec: VideoCodec;
  quality: Quality;
  crf: number;
  resolution: 'keep' | `${number}`;
  fps: 'keep' | `${number}`;
  speed: Speed;
  audioKbps: number;
  removeAudio: boolean;
  copy: boolean;
}

export interface BitrateMode {
  videoKbps: number;
  /** Lower the output to this height (never upscales). */
  height?: number;
  pass?: { index: 1 | 2; logFile: string };
}

export interface Plan {
  args: string[];
  warnings: Warning[];
  copiesVideo: boolean;
  copiesAudio: boolean;
}

function allowed(list: string[] | 'any' | 'none', codec: string | undefined): boolean {
  if (!codec) return false;
  if (list === 'any') return true;
  if (list === 'none') return false;
  return list.includes(codec);
}

/** Whether the video stream may be copied: CONVERSIONS.md "Stream copy". */
export function canCopyVideo(
  info: MediaInfo,
  to: string,
  o: VideoOptions,
  sized: boolean,
): boolean {
  const c = CONTAINERS[to];
  const v = info.video;
  if (!c || !v || !o.copy || sized) return false;
  if (o.resolution !== 'keep' || o.fps !== 'keep' || o.quality === 'custom') return false;
  // A codec chosen other than the default and other than the source's means "re-encode to this".
  if (o.codec !== c.defaultCodec && o.codec !== v.codec) return false;
  return allowed(c.copyVideo, v.codec);
}

export function canCopyAudio(
  info: MediaInfo,
  to: string,
  o: VideoOptions,
  sized: boolean,
): boolean {
  const c = CONTAINERS[to];
  const a = info.audio[0];
  if (!c || !a || !o.copy || o.removeAudio || sized) return false;
  if (o.audioKbps !== c.audioKbps) return false;
  return allowed(c.copyAudio, a.codec);
}

function speedArgs(codec: VideoCodec, speed: Speed): string[] {
  switch (codec) {
    case 'h264':
    case 'hevc':
      return ['-preset', { faster: 'veryfast', balanced: 'medium', slower: 'slow' }[speed]];
    case 'vp9':
      return [
        '-deadline',
        'good',
        '-cpu-used',
        { faster: '5', balanced: '3', slower: '1' }[speed],
        '-row-mt',
        '1',
      ];
    case 'av1':
      return ['-preset', { faster: '10', balanced: '8', slower: '5' }[speed]];
    case 'mpeg4':
      return [];
  }
}

const ENCODER: Record<VideoCodec, string> = {
  h264: 'libx264',
  hevc: 'libx265',
  vp9: 'libvpx-vp9',
  av1: 'libsvtav1',
  mpeg4: 'mpeg4',
};

export function crfFor(codec: VideoCodec, quality: Quality, custom: number): number {
  if (quality === 'custom') {
    const [lo, hi] = CRF_RANGE[codec];
    return Math.min(hi, Math.max(lo, Math.round(custom)));
  }
  return CRF[codec][quality];
}

/** A value inside -x265-params, where \\, ' and : have a meaning: every Windows path has two of them. */
function x265Value(value: string): string {
  return value.replace(/[\\':]/g, '\\$&');
}

/** Video encoder arguments: rate control, speed, pixel format. */
export function videoEncoderArgs(
  codec: VideoCodec,
  to: string,
  o: VideoOptions,
  bitrate?: BitrateMode,
): string[] {
  const out = ['-c:v', ENCODER[codec]];
  if (bitrate) {
    const k = Math.max(16, Math.round(bitrate.videoKbps));
    out.push('-b:v', `${k}k`);
    if (codec !== 'av1') out.push('-maxrate', `${Math.round(k * 1.5)}k`, '-bufsize', `${k * 2}k`);
    if (bitrate.pass) {
      if (codec === 'hevc')
        out.push(
          '-x265-params',
          `pass=${bitrate.pass.index}:stats=${x265Value(bitrate.pass.logFile)}`,
        );
      else if (codec !== 'av1')
        out.push('-pass', String(bitrate.pass.index), '-passlogfile', bitrate.pass.logFile);
    }
  } else {
    const q = crfFor(codec, o.quality, o.crf);
    if (codec === 'mpeg4') out.push('-q:v', String(q));
    else out.push('-crf', String(q));
    if (codec === 'vp9') out.push('-b:v', '0');
  }
  out.push(...speedArgs(codec, o.speed));
  out.push('-pix_fmt', 'yuv420p');
  if (codec === 'hevc' && (to === 'mp4' || to === 'mov')) out.push('-tag:v', 'hvc1');
  return out;
}

/** Scaling: never above the source height; odd sizes are made even for 4:2:0. */
export function videoFilters(info: MediaInfo, o: VideoOptions, bitrate?: BitrateMode): string[] {
  const v = info.video;
  if (!v) return [];
  const filters: string[] = [];
  const wanted = bitrate?.height ?? (o.resolution === 'keep' ? null : Number(o.resolution));
  if (wanted !== null && v.displayHeight > wanted) filters.push(`scale=-2:${wanted}`);
  else if (v.displayWidth % 2 === 1 || v.displayHeight % 2 === 1)
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  const out: string[] = [];
  if (filters.length > 0) out.push('-vf', filters.join(','));
  if (o.fps !== 'keep') out.push('-r', o.fps);
  return out;
}

const AUDIO_ENCODER: Record<Container['audioCodec'], string> = {
  aac: 'aac',
  opus: 'libopus',
  mp3: 'libmp3lame',
};

// The layouts libopus accepts. ffmpeg picks the nearest one, so 5.1(side), which AC-3 films use,
// becomes 5.1 instead of an error.
const OPUS_LAYOUTS = ['-af', 'aformat=channel_layouts=7.1|6.1|5.1|5.0|quad|3.0|stereo|mono'];

function subtitleArgs(info: MediaInfo, to: string, warnings: Warning[]): string[] {
  if (info.subtitles.length === 0) return [];
  const out: string[] = [];
  if (to === 'mkv') {
    // Matroska takes every subtitle as it is, except MP4's mov_text, which becomes SRT.
    info.subtitles.forEach((s, k) => {
      out.push('-map', `0:${s.index}`, `-c:s:${k}`, s.codec === 'mov_text' ? 'srt' : 'copy');
    });
    return out;
  }
  if (to === 'avi') {
    warnings.push({
      code: 'subtitles-dropped',
      message: 'AVI cannot hold subtitles; they were left out.',
    });
    return out;
  }
  const text = info.subtitles.filter((s) => s.text);
  for (const s of text) out.push('-map', `0:${s.index}`);
  if (text.length > 0) out.push('-c:s', to === 'webm' ? 'webvtt' : 'mov_text');
  if (text.length < info.subtitles.length) {
    warnings.push({
      code: 'subtitles-dropped',
      message: 'Picture-based subtitles cannot be kept in this format and were left out.',
    });
  }
  return out;
}

/** Output arguments for video → video. */
export function buildVideoArgs(
  info: MediaInfo,
  to: string,
  o: VideoOptions,
  output: string,
  bitrate?: BitrateMode,
): Plan {
  const c = CONTAINERS[to];
  if (!c) throw new Error(`no container ${to}`);
  const warnings: Warning[] = [];
  const sized = bitrate !== undefined;
  const copiesVideo = canCopyVideo(info, to, o, sized);
  const copiesAudio = canCopyAudio(info, to, o, sized);
  const passOne = bitrate?.pass?.index === 1;
  const args: string[] = ['-map', '0:v:0'];
  if (o.removeAudio || passOne) args.push('-an');
  else args.push('-map', to === 'mkv' ? '0:a?' : '0:a:0?');
  if (!passOne) args.push(...subtitleArgs(info, to, warnings));
  args.push('-map_metadata', '0', '-map_chapters', '0');
  if (copiesVideo) {
    args.push('-c:v', 'copy');
    if (info.video?.codec === 'hevc' && (to === 'mp4' || to === 'mov')) args.push('-tag:v', 'hvc1');
  } else {
    args.push(...videoFilters(info, o, bitrate), ...videoEncoderArgs(o.codec, to, o, bitrate));
  }
  if (!o.removeAudio && !passOne && info.audio.length > 0) {
    if (copiesAudio) args.push('-c:a', 'copy');
    else {
      args.push('-c:a', AUDIO_ENCODER[c.audioCodec], '-b:a', `${Math.round(o.audioKbps)}k`);
      if (c.audioCodec === 'opus') args.push(...OPUS_LAYOUTS);
    }
  }
  if (c.faststart && !passOne) args.push('-movflags', '+faststart');
  if (passOne) args.push('-f', 'null', output);
  else args.push('-f', c.muxer, output);
  return { args, warnings, copiesVideo, copiesAudio };
}

// ---------- audio ----------

export interface AudioTarget {
  muxer: string;
  encoder: string;
  lossy: boolean;
  defaultKbps: number;
  ladder: number[];
  /** Source codecs that can be copied as they are. */
  copyFrom: string[];
  coverArt: boolean;
  bitDepth: boolean;
}

export const AUDIO_TARGETS: Record<string, AudioTarget> = {
  mp3: {
    muxer: 'mp3',
    encoder: 'libmp3lame',
    lossy: true,
    defaultKbps: 192,
    ladder: [320, 256, 224, 192, 160, 128, 112, 96, 80, 64, 48, 40, 32],
    copyFrom: ['mp3'],
    coverArt: true,
    bitDepth: false,
  },
  m4a: {
    muxer: 'mp4',
    encoder: 'aac',
    lossy: true,
    defaultKbps: 160,
    ladder: [320, 256, 192, 160, 128, 112, 96, 80, 64, 48, 32],
    copyFrom: ['aac'],
    coverArt: true,
    bitDepth: false,
  },
  aac: {
    muxer: 'adts',
    encoder: 'aac',
    lossy: true,
    defaultKbps: 160,
    ladder: [320, 256, 192, 160, 128, 112, 96, 80, 64, 48, 32],
    copyFrom: ['aac'],
    coverArt: false,
    bitDepth: false,
  },
  ogg: {
    muxer: 'ogg',
    encoder: 'libvorbis',
    lossy: true,
    defaultKbps: 160,
    ladder: [320, 256, 192, 160, 128, 112, 96, 80, 64, 48, 32],
    copyFrom: ['vorbis'],
    coverArt: false,
    bitDepth: false,
  },
  opus: {
    muxer: 'opus',
    encoder: 'libopus',
    lossy: true,
    defaultKbps: 128,
    ladder: [256, 192, 160, 128, 96, 64, 48, 32, 24, 16],
    copyFrom: ['opus'],
    coverArt: false,
    bitDepth: false,
  },
  flac: {
    muxer: 'flac',
    encoder: 'flac',
    lossy: false,
    defaultKbps: 0,
    ladder: [],
    copyFrom: ['flac'],
    coverArt: true,
    bitDepth: true,
  },
  wav: {
    muxer: 'wav',
    encoder: 'pcm',
    lossy: false,
    defaultKbps: 0,
    ladder: [],
    copyFrom: [],
    coverArt: false,
    bitDepth: true,
  },
  aiff: {
    muxer: 'aiff',
    encoder: 'pcm',
    lossy: false,
    defaultKbps: 0,
    ladder: [],
    copyFrom: [],
    coverArt: false,
    bitDepth: true,
  },
};

export interface AudioOptions {
  kbps: number;
  sampleRate: 'keep' | `${number}`;
  channels: 'keep' | 'stereo' | 'mono';
  /** Left out: FLAC keeps the depth of the source (Compress). */
  bitDepth?: 16 | 24;
  /** flac compression level */
  level?: number;
  copy?: boolean;
}

function pcmCodec(to: string, depth: 16 | 24 = 16): string {
  const endian = to === 'aiff' ? 'be' : 'le';
  return `pcm_s${depth}${endian}`;
}

export function canCopyAudioStream(
  info: MediaInfo,
  to: string,
  o: AudioOptions,
  sized: boolean,
): boolean {
  const t = AUDIO_TARGETS[to];
  const a = info.audio[0];
  if (!t || !a || sized || o.copy === false) return false;
  if (o.sampleRate !== 'keep' || o.channels !== 'keep') return false;
  if (t.lossy && o.kbps !== t.defaultKbps) return false;
  if (t.bitDepth) return false;
  return t.copyFrom.includes(a.codec);
}

/**
 * libvorbis has no bitrate modes below 44.1 kHz at common bitrates, so Ogg output is resampled
 * to at least 44.1 kHz; other targets keep the source rate unless the user chose one.
 */
export function outputSampleRate(info: MediaInfo, to: string, o: AudioOptions): number | null {
  const chosen = o.sampleRate === 'keep' ? null : Number(o.sampleRate);
  if (to !== 'ogg') return chosen;
  const rate = chosen ?? info.audio[0]?.sampleRate ?? 44100;
  return rate < 44100 ? 44100 : chosen;
}

/** Clamp a Vorbis bitrate to what libvorbis accepts at 44.1/48 kHz (mono ≤ 192, stereo ≥ 48). */
export function vorbisSafeKbps(info: MediaInfo, to: string, o: AudioOptions, kbps: number): number {
  const k = Math.round(kbps);
  if (to !== 'ogg') return k;
  const channels =
    o.channels === 'mono' ? 1 : o.channels === 'stereo' ? 2 : (info.audio[0]?.channels ?? 2);
  if (channels === 1) return Math.min(192, Math.max(32, k));
  if (channels === 2) return Math.min(320, Math.max(48, k));
  return k;
}

/** Output arguments for audio and video → audio. */
export function buildAudioArgs(
  info: MediaInfo,
  to: string,
  o: AudioOptions,
  output: string,
  sizedKbps?: number,
): Plan {
  const t = AUDIO_TARGETS[to];
  if (!t) throw new Error(`no audio target ${to}`);
  const copiesAudio = canCopyAudioStream(info, to, o, sizedKbps !== undefined);
  const args: string[] = ['-map', '0:a:0'];
  const cover = t.coverArt && info.attachedPic !== null;
  if (cover && info.attachedPic) {
    args.push(
      '-map',
      `0:${info.attachedPic.index}`,
      '-c:v',
      'copy',
      '-disposition:v:0',
      'attached_pic',
    );
  } else {
    args.push('-vn');
  }
  args.push('-sn', '-dn', '-map_metadata', '0');
  if (copiesAudio) {
    args.push('-c:a', 'copy');
  } else if (t.encoder === 'pcm') {
    args.push('-c:a', pcmCodec(to, o.bitDepth));
  } else if (t.encoder === 'flac') {
    args.push('-c:a', 'flac', '-compression_level', String(o.level ?? 5));
    if (o.bitDepth) args.push('-sample_fmt', o.bitDepth === 24 ? 's32' : 's16');
    if (o.bitDepth === 24) args.push('-bits_per_raw_sample', '24');
  } else {
    args.push('-c:a', t.encoder, '-b:a', `${vorbisSafeKbps(info, to, o, sizedKbps ?? o.kbps)}k`);
  }
  if (!copiesAudio) {
    const rate = outputSampleRate(info, to, o);
    if (rate !== null) args.push('-ar', String(rate));
    if (o.channels !== 'keep') args.push('-ac', o.channels === 'mono' ? '1' : '2');
    else if (to === 'opus') args.push(...OPUS_LAYOUTS);
    // Surround is folded down to stereo for the formats people play on stereo devices.
    else if ((to === 'mp3' || to === 'aac' || to === 'm4a') && (info.audio[0]?.channels ?? 2) > 2)
      args.push('-ac', '2');
  }
  if (to === 'm4a') args.push('-movflags', '+faststart');
  args.push('-f', t.muxer, output);
  return { args, warnings: [], copiesVideo: false, copiesAudio };
}

// ---------- GIF ----------

export interface GifOptions {
  fps: number;
  width: number;
  loop: boolean;
  /** Palette size (default 256); Compress uses fewer, which is what makes a GIF smaller. */
  colours?: number;
}

/** Video (or GIF) → GIF with a generated palette, in one filter graph. */
export function buildGifArgs(info: MediaInfo, o: GifOptions, output: string): Plan {
  const srcW = info.video?.displayWidth ?? o.width;
  const width = Math.max(2, Math.min(o.width, srcW));
  const srcFps = info.video?.fps ?? o.fps;
  const fps = Math.max(1, Math.min(o.fps, srcFps));
  const colours = Math.max(2, Math.min(256, Math.round(o.colours ?? 256)));
  const palette = colours < 256 ? `:max_colors=${colours}` : '';
  // diff_mode=rectangle re-dithers only the part of each frame that changed, so the encoder
  // can reuse the rest of the previous frame.
  const graph = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff${palette}[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
  return {
    args: [
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-vf',
      graph,
      '-loop',
      o.loop ? '0' : '-1',
      '-f',
      'gif',
      output,
    ],
    warnings: [],
    copiesVideo: false,
    copiesAudio: false,
  };
}
