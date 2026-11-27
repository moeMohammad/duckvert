// Every converter descriptor. Imported by main (registry) and the renderer (targets, forms).
import { imageDescriptor } from './image/descriptor.ts';
import type { ConverterDescriptor } from './types.ts';

export const DESCRIPTORS: readonly ConverterDescriptor[] = [imageDescriptor];
