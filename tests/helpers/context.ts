import type { EnginePaths, RunContext } from '../../src/converters/types.ts';

/** A run context that ignores progress, logs and prints, for tests that call a runner directly. */
export function testContext(engines: Partial<EnginePaths> = {}): RunContext {
  return {
    signal: new AbortController().signal,
    progress: () => {},
    log: () => {},
    spawned: () => {},
    engines: { ffmpeg: '', ffprobe: '', ...engines },
    host: { printToPdf: async () => {} },
  };
}
