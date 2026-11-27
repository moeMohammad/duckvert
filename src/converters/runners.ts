// Every converter runner. Imported by the worker only: these modules load native code.
import { imageRunner } from './image/run.ts';
import type { ConverterRunner } from './types.ts';

export const RUNNERS: readonly ConverterRunner[] = [imageRunner];
