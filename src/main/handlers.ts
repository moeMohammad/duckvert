// Maps each IPC channel to the service that answers it. Services are passed in, so tests can
// build the full handler table without Electron.
import type { Job } from '../shared/jobs.ts';
import type { Handlers } from './ipc.ts';

export interface HandlerDeps {
  jobs: { list(): Job[] };
}

export function createHandlers(deps: HandlerDeps): Handlers {
  return {
    'jobs:list': () => deps.jobs.list(),
  };
}
