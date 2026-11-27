// Resolves a job (op, input formats, target) to the one converter whose route matches.

import {
  type ConverterDescriptor,
  expandRoute,
  laneOf,
  needsLibreOffice,
  type ResolvedRoute,
  type Route,
  routeMatches,
} from '../converters/types.ts';
import { ConvertError, type Lane, type Op } from '../shared/jobs.ts';

export interface Resolution {
  descriptor: ConverterDescriptor;
  route: Route;
  resolved: ResolvedRoute;
  lane: Lane;
  needsEngine: boolean;
}

export interface Registry {
  descriptors: readonly ConverterDescriptor[];
  /** Throws ConvertError('unsupported-route') when nothing matches. */
  resolve(op: Op, fromFormats: readonly string[], to: string): Resolution;
  get(id: string): ConverterDescriptor | undefined;
  /** Every (op, from, to, converter) covered by the descriptors. */
  expand(): { op: Op; from: string; to: string; converterId: string }[];
}

export function createRegistry(descriptors: readonly ConverterDescriptor[]): Registry {
  return {
    descriptors,
    get: (id) => descriptors.find((d) => d.id === id),
    resolve(op, fromFormats, to) {
      for (const descriptor of descriptors) {
        for (const route of descriptor.routes) {
          if (!routeMatches(route, op, fromFormats, to)) continue;
          const resolved: ResolvedRoute = { op, from: [...fromFormats], to };
          return {
            descriptor,
            route,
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
    expand() {
      const out: { op: Op; from: string; to: string; converterId: string }[] = [];
      for (const d of descriptors) {
        for (const r of d.routes)
          for (const e of expandRoute(r)) out.push({ ...e, converterId: d.id });
      }
      return out;
    },
  };
}
