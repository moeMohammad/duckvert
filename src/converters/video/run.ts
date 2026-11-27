// Video → video (with stream copy where the container allows), video → audio, compress video.
import { rm } from 'node:fs/promises';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import { AUDIO_WRITE } from '../../shared/media-options.ts';
import {
  type BitrateMode,
  buildVideoArgs,
  CONTAINERS,
  type VideoCodec,
  type VideoOptions,
} from '../lib/ffmpeg-plan.ts';
import {
  bool,
  encode,
  missedWarning,
  nullOutput,
  num,
  outputPath,
  passLog,
  removePassLogs,
  requireDuration,
  runAudioJob,
  sizeOf,
  str,
  targetBytes,
} from '../lib/media-run.ts';
import { isHdr, type MediaInfo, probe } from '../lib/probe.ts';
import { correctedKbps, pickHeight, videoBudget } from '../lib/size-target.ts';
import type { ConverterRunner, RunContext, RunRequest, RunResult } from '../types.ts';

const COMPRESS_QUALITY = { light: 'high', balanced: 'balanced', strong: 'small' } as const;

export function videoOptions(req: RunRequest, to: string, info: MediaInfo): VideoOptions {
  const o = req.options;
  const c = CONTAINERS[to];
  if (!c) throw new ConvertError('unsupported-route', `Cannot write ${to}.`);
  if (req.op === 'compress') {
    const level = str(o.level, 'balanced') as keyof typeof COMPRESS_QUALITY;
    const source = info.video?.codec as VideoCodec | undefined;
    const codec = source && c.codecs.includes(source) ? source : c.defaultCodec;
    return {
      codec,
      quality: COMPRESS_QUALITY[level] ?? 'balanced',
      crf: 0,
      resolution: level === 'strong' ? '720' : 'keep',
      fps: 'keep',
      speed: 'balanced',
      audioKbps: c.audioKbps,
      removeAudio: false,
      copy: false,
    };
  }
  const codec = str(o.codec, c.defaultCodec) as VideoCodec;
  return {
    codec: c.codecs.includes(codec) ? codec : c.defaultCodec,
    quality: str(o.quality, 'balanced') as VideoOptions['quality'],
    crf: num(o.crf, 23),
    resolution: str(o.resolution, 'keep') as VideoOptions['resolution'],
    fps: str(o.fps, 'keep') as VideoOptions['fps'],
    speed: str(o.speed, 'balanced') as VideoOptions['speed'],
    audioKbps: num(o.audioBitrate, c.audioKbps),
    removeAudio: bool(o.removeAudio, false),
    copy: bool(o.copy, true),
  };
}

async function encodeAtBitrate(
  req: RunRequest,
  ctx: RunContext,
  info: MediaInfo,
  to: string,
  o: VideoOptions,
  out: string,
  mode: Omit<BitrateMode, 'pass'>,
): Promise<Warning[]> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  const log = passLog(req.stagingDir);
  if (o.codec === 'av1') {
    // SVT-AV1 is driven by a single bitrate pass.
    const plan = buildVideoArgs(info, to, o, out, mode);
    await encode(ctx, first.path, first.format, plan.args, info.duration);
    return plan.warnings;
  }
  const one = buildVideoArgs(info, to, o, nullOutput(), {
    ...mode,
    pass: { index: 1, logFile: log },
  });
  await encode(ctx, first.path, first.format, one.args, info.duration, { index: 1, of: 2 });
  const two = buildVideoArgs(info, to, o, out, { ...mode, pass: { index: 2, logFile: log } });
  await encode(ctx, first.path, first.format, two.args, info.duration, { index: 2, of: 2 });
  await removePassLogs(req.stagingDir);
  return two.warnings;
}

async function sizedVideo(
  req: RunRequest,
  ctx: RunContext,
  info: MediaInfo,
  to: string,
  o: VideoOptions,
  out: string,
  maxBytes: number,
): Promise<Warning[]> {
  const duration = requireDuration(info);
  const v = info.video;
  if (!v) throw new ConvertError('input-corrupt', 'This file has no video.');
  const hasAudio = !o.removeAudio && info.audio.length > 0;
  const budget = videoBudget(maxBytes, duration, o.audioKbps, hasAudio);
  const height = pickHeight(
    budget.videoKbps,
    v.displayWidth,
    v.displayHeight,
    v.fps ?? 30,
    o.codec,
  );
  const sized: VideoOptions = { ...o, audioKbps: budget.audioKbps || o.audioKbps };
  const mode = { videoKbps: budget.videoKbps, ...(height < v.displayHeight ? { height } : {}) };
  const warnings = await encodeAtBitrate(req, ctx, info, to, sized, out, mode);
  const size = await sizeOf(out);
  if (size <= maxBytes) return warnings;
  // One correction, never a third encode.
  const corrected = { ...mode, videoKbps: correctedKbps(mode.videoKbps, maxBytes, size) };
  await rm(out, { force: true });
  const again = await encodeAtBitrate(req, ctx, info, to, sized, out, corrected);
  const size2 = await sizeOf(out);
  return size2 <= maxBytes ? again : [...again, missedWarning(maxBytes, size2)];
}

async function run(req: RunRequest, ctx: RunContext): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  ctx.progress(null);
  const info = await probe(ctx, first.path, first.format);
  const to = req.op === 'compress' ? first.format : req.to;
  if (AUDIO_WRITE.includes(to)) return runAudioJob(req, ctx, info);
  if (!info.video)
    throw new ConvertError('input-corrupt', 'This file has no video picture to convert.');
  const o = videoOptions(req, to, info);
  const warnings: Warning[] = [];
  if (isHdr(info.video)) {
    warnings.push({
      code: 'hdr-not-tone-mapped',
      message: 'HDR video was converted without tone mapping; colours may look flat.',
    });
  }
  const inputBytes = await sizeOf(first.path);
  const maxBytes = targetBytes(req, inputBytes);
  const out = outputPath(req, to);
  if (maxBytes !== null) {
    warnings.push(...(await sizedVideo(req, ctx, info, to, o, out, maxBytes)));
  } else {
    const plan = buildVideoArgs(info, to, o, out);
    if (plan.copiesVideo && plan.copiesAudio) ctx.log('Copying streams without re-encoding.');
    await encode(ctx, first.path, first.format, plan.args, info.duration);
    warnings.push(...plan.warnings);
  }
  if (req.op === 'compress' && (await sizeOf(out)) >= inputBytes) {
    return { outputs: [], warnings: [], skipped: 'already-optimal' };
  }
  ctx.progress(1);
  return { outputs: [out], warnings };
}

export const videoRunner: ConverterRunner = { id: 'video', run };
