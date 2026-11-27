// Video → GIF (palette in one filter graph), GIF → video, and compressing GIFs.
import { rename, rm } from 'node:fs/promises';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import {
  buildGifArgs,
  buildVideoArgs,
  CONTAINERS,
  type GifOptions,
  type VideoOptions,
} from '../lib/ffmpeg-plan.ts';
import {
  bool,
  encode,
  missedWarning,
  num,
  outputPath,
  sizeOf,
  str,
  targetBytes,
} from '../lib/media-run.ts';
import { type MediaInfo, probe } from '../lib/probe.ts';
import type { ConverterRunner, RunContext, RunRequest, RunResult } from '../types.ts';

const COMPRESS: Record<string, { fps: number | null; scale: number }> = {
  light: { fps: null, scale: 1 },
  balanced: { fps: 15, scale: 0.8 },
  strong: { fps: 10, scale: 0.6 },
};

/** Size ladder for GIFs: frame rate to 15, then 10, then width down 20% at a time. */
export function gifLadder(start: GifOptions): GifOptions[] {
  const steps: GifOptions[] = [start];
  for (const fps of [15, 10])
    if (fps < (steps.at(-1)?.fps ?? fps + 1)) steps.push({ ...start, fps });
  let width = start.width;
  const last = steps.at(-1) ?? start;
  for (let i = 0; i < 5; i++) {
    width = Math.max(16, Math.round(width * 0.8));
    steps.push({ ...last, width });
  }
  return steps;
}

async function toGif(
  req: RunRequest,
  ctx: RunContext,
  info: MediaInfo,
  start: GifOptions,
  maxBytes: number | null,
): Promise<{ out: string; warnings: Warning[] }> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  const out = outputPath(req, 'gif');
  const steps = maxBytes === null ? [start] : gifLadder(start);
  let best: { path: string; size: number } | null = null;
  for (let i = 0; i < steps.length; i++) {
    const attempt = i === 0 ? out : outputPath(req, 'gif', `.try${i}`);
    await encode(
      ctx,
      first.path,
      first.format,
      buildGifArgs(info, steps[i] as GifOptions, attempt).args,
      info.duration,
    );
    const size = await sizeOf(attempt);
    if (!best || size < best.size) {
      if (best && best.path !== out) await rm(best.path, { force: true });
      best = { path: attempt, size };
    } else if (attempt !== out) {
      await rm(attempt, { force: true });
    }
    if (maxBytes === null || size <= maxBytes) break;
  }
  if (!best) throw new ConvertError('internal', 'No GIF was written.');
  if (best.path !== out) {
    await rm(out, { force: true });
    await rename(best.path, out);
  }
  const warnings =
    maxBytes !== null && best.size > maxBytes ? [missedWarning(maxBytes, best.size)] : [];
  return { out, warnings };
}

async function run(req: RunRequest, ctx: RunContext): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  ctx.progress(null);
  const info = await probe(ctx, first.path, first.format);
  if (!info.video) throw new ConvertError('input-corrupt', 'This file has no picture to convert.');
  const o = req.options;
  const inputBytes = await sizeOf(first.path);

  if (req.op === 'compress') {
    const level = COMPRESS[str(o.level, 'balanced')] ?? COMPRESS.balanced;
    const srcFps = info.video.fps ?? 10;
    const mode = str(o.mode, 'level');
    const start: GifOptions =
      mode === 'level' && level
        ? {
            fps: level.fps === null ? srcFps : Math.min(srcFps, level.fps),
            width: Math.round(info.video.displayWidth * level.scale),
            loop: true,
          }
        : { fps: srcFps, width: info.video.displayWidth, loop: true };
    const { out, warnings } = await toGif(req, ctx, info, start, targetBytes(req, inputBytes));
    if ((await sizeOf(out)) >= inputBytes)
      return { outputs: [], warnings: [], skipped: 'already-optimal' };
    return { outputs: [out], warnings };
  }

  if (req.to === 'gif') {
    const start: GifOptions = {
      fps: num(o.fps, 12),
      width: num(o.width, 480),
      loop: bool(o.loop, true),
    };
    const { out, warnings } = await toGif(req, ctx, info, start, targetBytes(req, inputBytes));
    return { outputs: [out], warnings };
  }

  const c = CONTAINERS[req.to];
  if (!c) throw new ConvertError('unsupported-route', `Cannot write ${req.to}.`);
  const vo: VideoOptions = {
    codec: c.defaultCodec,
    quality: str(o.quality, 'balanced') as VideoOptions['quality'],
    crf: 0,
    resolution: 'keep',
    fps: 'keep',
    speed: 'balanced',
    audioKbps: c.audioKbps,
    removeAudio: true,
    copy: false,
  };
  const out = outputPath(req, req.to);
  await encode(
    ctx,
    first.path,
    first.format,
    buildVideoArgs(info, req.to, vo, out).args,
    info.duration,
  );
  ctx.progress(1);
  return { outputs: [out], warnings: [] };
}

export const gifRunner: ConverterRunner = { id: 'gif', run };
