import { ConvertError } from '../../shared/jobs.ts';

/**
 * Run one step of a job that takes several files, so a failure says which file caused it.
 * A single-input job does not need this: its row already shows the file.
 */
export async function forInput<T>(path: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    const code = err instanceof ConvertError ? err.code : 'internal';
    throw new ConvertError(code, err instanceof Error ? err.message : String(err), path);
  }
}
