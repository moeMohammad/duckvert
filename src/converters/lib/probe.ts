// ffprobe output → the facts the media runners need. Parsing is pure; running is separate.
import { ConvertError } from '../../shared/jobs.ts';
import type { RunContext } from '../types.ts';
import { runEngine } from './engine.ts';
import { demuxerArgs, ffprobeArgs } from './ffmpeg-args.ts';

export interface VideoStream {
  index: number;
  codec: string;
  width: number;
  height: number;
  /** Displayed size, after rotation metadata. */
  displayWidth: number;
  displayHeight: number;
  rotation: number;
  fps: number | null;
  pixFmt: string;
  colorTransfer: string;
  attachedPic: boolean;
}

export interface AudioStream {
  index: number;
  codec: string;
  channels: number;
  sampleRate: number;
  bitRate: number | null;
}

export interface SubtitleStream {
  index: number;
  codec: string;
  text: boolean;
}

export interface MediaInfo {
  formatName: string;
  duration: number | null;
  bitRate: number | null;
  video: VideoStream | null;
  audio: AudioStream[];
  subtitles: SubtitleStream[];
  attachedPic: VideoStream | null;
  hasChapters: boolean;
}

const TEXT_SUBTITLES = new Set([
  'subrip',
  'srt',
  'ass',
  'ssa',
  'webvtt',
  'mov_text',
  'text',
  'tx3g',
]);

/** "30000/1001" → 29.97; "0/0", "N/A" and missing → null. */
export function parseRate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const [n, d] = value.split('/').map(Number);
  if (n === undefined || !Number.isFinite(n) || n <= 0) return null;
  if (d === undefined) return n;
  if (!Number.isFinite(d) || d <= 0) return null;
  return n / d;
}

function num(value: unknown): number | null {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

function rotationOf(stream: Record<string, unknown>): number {
  const side = Array.isArray(stream.side_data_list)
    ? (stream.side_data_list as Record<string, unknown>[])
    : [];
  for (const s of side) {
    const r = num(s.rotation);
    if (r !== null) return ((Math.round(r) % 360) + 360) % 360;
  }
  const tags = (stream.tags ?? {}) as Record<string, unknown>;
  const r = num(tags.rotate);
  return r === null ? 0 : ((Math.round(r) % 360) + 360) % 360;
}

export function parseProbe(json: unknown): MediaInfo {
  if (typeof json !== 'object' || json === null)
    throw new ConvertError('input-corrupt', 'The file could not be read as media.');
  const root = json as {
    format?: Record<string, unknown>;
    streams?: Record<string, unknown>[];
    chapters?: unknown[];
  };
  const format = root.format ?? {};
  const streams = Array.isArray(root.streams) ? root.streams : [];
  let video: VideoStream | null = null;
  let attachedPic: VideoStream | null = null;
  const audio: AudioStream[] = [];
  const subtitles: SubtitleStream[] = [];
  for (const s of streams) {
    const index = num(s.index) ?? 0;
    const codec = String(s.codec_name ?? '');
    switch (s.codec_type) {
      case 'video': {
        const disposition = (s.disposition ?? {}) as Record<string, unknown>;
        const width = num(s.width) ?? 0;
        const height = num(s.height) ?? 0;
        const rotation = rotationOf(s);
        const swap = rotation === 90 || rotation === 270;
        const v: VideoStream = {
          index,
          codec,
          width,
          height,
          displayWidth: swap ? height : width,
          displayHeight: swap ? width : height,
          rotation,
          fps: parseRate(s.avg_frame_rate) ?? parseRate(s.r_frame_rate),
          pixFmt: String(s.pix_fmt ?? ''),
          colorTransfer: String(s.color_transfer ?? ''),
          attachedPic: disposition.attached_pic === 1,
        };
        if (v.attachedPic) attachedPic ??= v;
        else video ??= v;
        break;
      }
      case 'audio':
        audio.push({
          index,
          codec,
          channels: num(s.channels) ?? 0,
          sampleRate: num(s.sample_rate) ?? 0,
          bitRate: num(s.bit_rate),
        });
        break;
      case 'subtitle':
        subtitles.push({ index, codec, text: TEXT_SUBTITLES.has(codec) });
        break;
      default:
        break;
    }
  }
  const duration = num(format.duration);
  return {
    formatName: String(format.format_name ?? ''),
    duration: duration !== null && duration > 0 ? duration : null,
    bitRate: num(format.bit_rate),
    video,
    audio,
    subtitles,
    attachedPic,
    hasChapters: Array.isArray(root.chapters) && root.chapters.length > 0,
  };
}

export function isHdr(v: VideoStream | null): boolean {
  return v !== null && (v.colorTransfer === 'smpte2084' || v.colorTransfer === 'arib-std-b67');
}

export async function probe(ctx: RunContext, input: string, format: string): Promise<MediaInfo> {
  const r = await runEngine(
    ctx,
    ctx.engines.ffprobe,
    [...demuxerArgs(format), ...ffprobeArgs(input)],
    {
      captureStdout: true,
      errorCode: 'input-corrupt',
    },
  );
  let json: unknown;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    throw new ConvertError('input-corrupt', 'The file could not be read as media.');
  }
  return parseProbe(json);
}
