// Shared steps for the ffmpeg-based runners: encode with progress, two-pass bitrate encodes,
// audio jobs (used by both `audio` and video → audio), and reading options.
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import type { OptionValue } from '../../shared/options.ts';
import type { RunContext, RunRequest, RunResult } from '../types.ts';
import { AUDIO_KBPS, FLAC_LEVEL } from './compress-levels.ts';
import { runEngine } from './engine.ts';
import { ffmpegInputFor, nullDevice } from './ffmpeg-args.ts';
import { AUDIO_TARGETS, type AudioOptions, buildAudioArgs } from './ffmpeg-plan.ts';
import type { MediaInfo } from './probe.ts';
import { progressParser } from './progress.ts';
import { audioKbpsFor, formatBytes, percentTarget } from './size-target.ts';

export const str = (v: OptionValue | undefined, d: string): string =>
  typeof v === 'string' ? v : d;
export const num = (v: OptionValue | undefined, d: number): number =>
  typeof v === 'number' ? v : d;
export const bool = (v: OptionValue | undefined, d: boolean): boolean =>
  typeof v === 'boolean' ? v : d;

export const EXT: Record<string, string> = {
  mp4: 'mp4',
  mkv: 'mkv',
  webm: 'webm',
  mov: 'mov',
  avi: 'avi',
  gif: 'gif',
  mp3: 'mp3',
  wav: 'wav',
  flac: 'flac',
  m4a: 'm4a',
  aac: 'aac',
  ogg: 'ogg',
  opus: 'opus',
  aiff: 'aiff',
};

export function outputPath(req: RunRequest, to: string, suffix = ''): string {
  return join(req.stagingDir, `${req.baseName || 'output'}${suffix}.${EXT[to] ?? to}`);
}

/** Run one ffmpeg encode; progress goes to the job (scaled into a pass when given). */
export async function encode(
  ctx: RunContext,
  input: string,
  format: string,
  outputArgs: string[],
  duration: number | null,
  pass?: { index: 1 | 2; of: 2 },
): Promise<void> {
  const parser = progressParser(duration, (f, note) => ctx.progress(f, note), pass);
  await runEngine(ctx, ctx.engines.ffmpeg, [...ffmpegInputFor(input, format), ...outputArgs], {
    onStdout: (t) => parser.push(t),
    errorCode: 'engine-failed',
  });
}

export async function sizeOf(path: string): Promise<number> {
  return (await stat(path)).size;
}

/** Remove two-pass log files from staging. */
export async function removePassLogs(stagingDir: string): Promise<void> {
  for (const name of await readdir(stagingDir).catch(() => [] as string[])) {
    if (name.startsWith('.pass')) await rm(join(stagingDir, name), { force: true });
  }
}

export function passLog(stagingDir: string): string {
  return join(stagingDir, '.pass');
}

export function nullOutput(): string {
  return nullDevice(process.platform);
}

/** maxBytes for this request: the option on convert routes, or the Compress mode. */
export function targetBytes(req: RunRequest, inputBytes: number): number | null {
  const o = req.options;
  if (req.op === 'compress') {
    const mode = str(o.mode, 'level');
    if (mode === 'size') return typeof o.maxBytes === 'number' ? o.maxBytes : null;
    if (mode === 'percent') return percentTarget(inputBytes, num(o.percent, 50));
    return null;
  }
  return typeof o.maxBytes === 'number' ? o.maxBytes : null;
}

export function requireDuration(info: MediaInfo): number {
  if (info.duration === null || !(info.duration > 0)) {
    throw new ConvertError(
      'unsupported-route',
      'The length of this file is unknown, so a size limit cannot be applied.',
    );
  }
  return info.duration;
}

export function missedWarning(maxBytes: number, actual: number): Warning {
  return {
    code: 'target-size-missed',
    message: `Could not get under ${formatBytes(maxBytes)}; the smallest result is ${formatBytes(actual)}.`,
  };
}

const COMPRESS_KBPS: Record<string, number> = AUDIO_KBPS;

/** Audio and video → audio. */
export async function runAudioJob(
  req: RunRequest,
  ctx: RunContext,
  info: MediaInfo,
): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  if (info.audio.length === 0)
    throw new ConvertError('shape-mismatch', 'This file has no sound to save.');
  const compress = req.op === 'compress';
  const to = compress ? first.format : req.to;
  const target = AUDIO_TARGETS[to];
  if (!target) throw new ConvertError('unsupported-route', `Cannot write ${to}.`);
  const o = req.options;
  const level = str(o.level, 'balanced');
  const opts: AudioOptions = {
    kbps: compress ? (COMPRESS_KBPS[level] ?? 128) : num(o.bitrate, target.defaultKbps),
    sampleRate: str(o.sampleRate, 'keep') as AudioOptions['sampleRate'],
    channels: str(o.channels, 'keep') as AudioOptions['channels'],
    ...(compress
      ? { level: FLAC_LEVEL, copy: false }
      : { bitDepth: str(o.bitDepth, '16') === '24' ? 24 : 16 }),
  };
  const inputBytes = await sizeOf(first.path);
  const maxBytes = target.lossy ? targetBytes(req, inputBytes) : null;
  const out = outputPath(req, to);
  const warnings: Warning[] = [];
  if (maxBytes === null) {
    await encode(
      ctx,
      first.path,
      first.format,
      buildAudioArgs(info, to, opts, out).args,
      info.duration,
    );
  } else {
    const duration = requireDuration(info);
    const floor = to === 'opus' ? 16 : 32;
    let kbps = audioKbpsFor(maxBytes, duration, target.ladder, floor);
    if (compress) kbps = Math.min(kbps, num(o.bitrate, kbps));
    for (let attempt = 0; ; attempt++) {
      await encode(
        ctx,
        first.path,
        first.format,
        buildAudioArgs(info, to, opts, out, kbps).args,
        duration,
      );
      const size = await sizeOf(out);
      if (size <= maxBytes) break;
      const lower = target.ladder.find((k) => k < kbps);
      if (attempt >= 3 || lower === undefined || lower < floor) {
        warnings.push(missedWarning(maxBytes, size));
        break;
      }
      kbps = lower;
    }
  }
  if (compress && (await sizeOf(out)) >= inputBytes) {
    return { outputs: [], warnings: [], skipped: 'already-optimal' };
  }
  ctx.progress(1);
  return { outputs: [out], warnings };
}
