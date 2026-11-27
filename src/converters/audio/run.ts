import { ConvertError } from '../../shared/jobs.ts';
import { runAudioJob } from '../lib/media-run.ts';
import { probe } from '../lib/probe.ts';
import type { ConverterRunner } from '../types.ts';

export const audioRunner: ConverterRunner = {
  id: 'audio',
  async run(req, ctx) {
    const first = req.inputs[0];
    if (!first) throw new ConvertError('internal', 'No input.');
    ctx.progress(null);
    const info = await probe(ctx, first.path, first.format);
    return runAudioJob(req, ctx, info);
  },
};
