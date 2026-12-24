// Every converter runner. Imported by the worker only: these modules load native code.
// Each runner's module is loaded by its first job, not when the worker starts. A worker serves
// one lane and usually one kind of file, and loading all of them (sharp, pdf-lib, pdfium, the
// XML, YAML and Markdown parsers) took about three times the CPU of the one it needs.
import { ConvertError } from '../shared/jobs.ts';
import type { ConverterRunner } from './types.ts';

export interface LazyRunner extends ConverterRunner {
  load(): Promise<ConverterRunner>;
}

export function lazyRunner(id: string, load: () => Promise<ConverterRunner>): LazyRunner {
  return {
    id,
    load,
    async run(req, ctx) {
      const runner = await load();
      // A cancel that arrived while the module was loading must not start the engine.
      if (ctx.signal.aborted) throw new ConvertError('cancelled');
      return runner.run(req, ctx);
    },
  };
}

export const RUNNERS: readonly LazyRunner[] = [
  lazyRunner('image', async () => (await import('./image/run.ts')).imageRunner),
  lazyRunner('video', async () => (await import('./video/run.ts')).videoRunner),
  lazyRunner('gif', async () => (await import('./gif/run.ts')).gifRunner),
  lazyRunner('audio', async () => (await import('./audio/run.ts')).audioRunner),
  lazyRunner('office', async () => (await import('./office/run.ts')).officeRunner),
  lazyRunner(
    'pdf-from-images',
    async () => (await import('./pdf-from-images/run.ts')).pdfFromImagesRunner,
  ),
  lazyRunner('pdf-merge', async () => (await import('./pdf-merge/run.ts')).pdfMergeRunner),
  lazyRunner('pdf-split', async () => (await import('./pdf-split/run.ts')).pdfSplitRunner),
  lazyRunner(
    'pdf-to-images',
    async () => (await import('./pdf-to-images/run.ts')).pdfToImagesRunner,
  ),
  lazyRunner('pdf-to-text', async () => (await import('./pdf-to-text/run.ts')).pdfToTextRunner),
  lazyRunner('data', async () => (await import('./data/run.ts')).dataRunner),
  lazyRunner('pdf-compress', async () => (await import('./pdf-compress/run.ts')).pdfCompressRunner),
  lazyRunner('markup', async () => (await import('./markup/run.ts')).markupRunner),
];
