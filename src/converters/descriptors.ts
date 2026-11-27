// Every converter descriptor. Imported by main (registry) and the renderer (targets, forms).
import { audioDescriptor } from './audio/descriptor.ts';
import { dataDescriptor } from './data/descriptor.ts';
import { gifDescriptor } from './gif/descriptor.ts';
import { imageDescriptor } from './image/descriptor.ts';
import { markupDescriptor } from './markup/descriptor.ts';
import { officeDescriptor } from './office/descriptor.ts';
import { pdfCompressDescriptor } from './pdf-compress/descriptor.ts';
import { pdfFromImagesDescriptor } from './pdf-from-images/descriptor.ts';
import { pdfMergeDescriptor } from './pdf-merge/descriptor.ts';
import { pdfSplitDescriptor } from './pdf-split/descriptor.ts';
import { pdfToImagesDescriptor } from './pdf-to-images/descriptor.ts';
import { pdfToTextDescriptor } from './pdf-to-text/descriptor.ts';
import type { ConverterDescriptor } from './types.ts';
import { videoDescriptor } from './video/descriptor.ts';

export const DESCRIPTORS: readonly ConverterDescriptor[] = [
  imageDescriptor,
  videoDescriptor,
  gifDescriptor,
  audioDescriptor,
  officeDescriptor,
  pdfFromImagesDescriptor,
  pdfMergeDescriptor,
  pdfSplitDescriptor,
  pdfToImagesDescriptor,
  pdfToTextDescriptor,
  dataDescriptor,
  pdfCompressDescriptor,
  markupDescriptor,
];
