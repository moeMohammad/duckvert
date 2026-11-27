// Runs an engine on behalf of a runner: wires cancel, PID reporting and the job log.
import type { ErrorCode } from '../../shared/jobs.ts';
import type { RunContext } from '../types.ts';
import { type RunOptions, type RunResult, run } from './spawn.ts';

export function runEngine(
  ctx: RunContext,
  command: string,
  args: string[],
  extra: Omit<RunOptions, 'signal' | 'onSpawn' | 'onStderrLine'> & { errorCode?: ErrorCode } = {},
): Promise<RunResult> {
  return run(command, args, {
    ...extra,
    signal: ctx.signal,
    onSpawn: (pid) => ctx.spawned(pid),
    onStderrLine: (line) => ctx.log(line),
  });
}
