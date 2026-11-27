import { join } from 'node:path';
import { ConvertError } from '../../shared/jobs.ts';
import { runSoffice } from '../lib/office-run.ts';
import type { ConverterRunner } from '../types.ts';
import { convertFilter, inputFilter } from './filters.ts';

export const officeRunner: ConverterRunner = {
  id: 'office',
  async run(req, ctx) {
    const first = req.inputs[0];
    if (!first) throw new ConvertError('internal', 'No input.');
    const o = req.options;
    const filter = convertFilter(first.format, req.to, {
      pageRange: typeof o.pageRange === 'string' ? o.pageRange : '',
      imageQuality: typeof o.imageQuality === 'number' ? o.imageQuality : 90,
      pdfa: o.pdfa === true,
    });
    const inFilter = inputFilter(first.format, req.to);
    const out = await runSoffice(ctx, {
      input: first.path,
      stagingDir: req.stagingDir,
      filter,
      output: join(req.stagingDir, `${req.baseName || 'output'}.${req.to}`),
      ...(inFilter ? { inFilter } : {}),
    });
    ctx.progress(1);
    return { outputs: [out], warnings: [] };
  },
};
