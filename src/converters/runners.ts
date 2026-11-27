// Every converter runner. Imported by the worker only: these modules load native code.
import { audioRunner } from './audio/run.ts';
import { dataRunner } from './data/run.ts';
import { gifRunner } from './gif/run.ts';
import { imageRunner } from './image/run.ts';
import { markupRunner } from './markup/run.ts';
import { officeRunner } from './office/run.ts';
import { pdfCompressRunner } from './pdf-compress/run.ts';
import { pdfFromImagesRunner } from './pdf-from-images/run.ts';
import { pdfMergeRunner } from './pdf-merge/run.ts';
import { pdfSplitRunner } from './pdf-split/run.ts';
import { pdfToImagesRunner } from './pdf-to-images/run.ts';
import { pdfToTextRunner } from './pdf-to-text/run.ts';
import type { ConverterRunner } from './types.ts';
import { videoRunner } from './video/run.ts';

export const RUNNERS: readonly ConverterRunner[] = [
  imageRunner,
  videoRunner,
  gifRunner,
  audioRunner,
  officeRunner,
  pdfFromImagesRunner,
  pdfMergeRunner,
  pdfSplitRunner,
  pdfToImagesRunner,
  pdfToTextRunner,
  dataRunner,
  pdfCompressRunner,
  markupRunner,
];
