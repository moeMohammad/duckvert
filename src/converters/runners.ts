// Every converter runner. Imported by the worker only: these modules load native code.
import { audioRunner } from './audio/run.ts';
import { gifRunner } from './gif/run.ts';
import { imageRunner } from './image/run.ts';
import { officeRunner } from './office/run.ts';
import type { ConverterRunner } from './types.ts';
import { videoRunner } from './video/run.ts';

export const RUNNERS: readonly ConverterRunner[] = [
  imageRunner,
  videoRunner,
  gifRunner,
  audioRunner,
  officeRunner,
];
