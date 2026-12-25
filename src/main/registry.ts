// Resolves a job (op, input formats, target) to the one converter whose route matches.

import {
  type ConverterDescriptor,
  laneOf,
  needsLibreOffice,
  type ResolvedRoute,
  routeMatches,
} from '../converters/types.ts';
import { ConvertError, type Lane, type Op } from '../shared/jobs.ts';

export interface Resolution {
  descriptor: ConverterDescriptor;
  resolved: ResolvedRoute;
  lane: Lane;
  needsEngine: boolean;
}

export interface Registry {
  /** Throws ConvertError('unsupported-route') when nothing matches. */
  resolve(op: Op, fromFormats: readonly string[], to: string): Resolution;
}

export function createRegistry(descriptors: readonly ConverterDescriptor[]): Registry {
  return {
    resolve(op, fromFormats, to) {
      for (const descriptor of descriptors) {
        for (const route of descriptor.routes) {
          if (!routeMatches(route, op, fromFormats, to)) continue;
          const resolved: ResolvedRoute = { op, from: [...fromFormats], to };
          return {
            descriptor,
            resolved,
            lane: laneOf(descriptor, resolved),
            needsEngine: needsLibreOffice(descriptor, resolved),
          };
        }
      }
      throw new ConvertError(
        'unsupported-route',
        `Converting ${[...new Set(fromFormats)].join(', ')} to ${to} (${op}) is not supported.`,
      );
    },
  };
}
