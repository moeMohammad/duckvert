import { join } from 'node:path';
import { REPO_ROOT } from './paths.ts';

/** Path of the fake engine script; run it as `node <script> …args`. */
export const FAKE_ENGINE = join(REPO_ROOT, 'tests', 'helpers', 'fake-engine.mjs');

export function fakeEngineCommand(args: string[]): { command: string; args: string[] } {
  return { command: process.execPath, args: [FAKE_ENGINE, ...args] };
}
