// Every converter descriptor. Imported by main (registry) and the renderer (targets, forms).
import { audioDescriptor } from './audio/descriptor.ts';
import { gifDescriptor } from './gif/descriptor.ts';
import { imageDescriptor } from './image/descriptor.ts';
import { officeDescriptor } from './office/descriptor.ts';
import type { ConverterDescriptor } from './types.ts';
import { videoDescriptor } from './video/descriptor.ts';

export const DESCRIPTORS: readonly ConverterDescriptor[] = [
  imageDescriptor,
  videoDescriptor,
  gifDescriptor,
  audioDescriptor,
  officeDescriptor,
];
