import { ConvertError, type ErrorCode } from '../../shared/jobs.ts';

/** Turn a file-system error into the error a user can act on. */
export function fsError(err: unknown, fallback: ErrorCode, what: string): ConvertError {
  if (err instanceof ConvertError) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case 'ENOSPC':
    case 'EDQUOT':
      return new ConvertError('disk-full', `There is not enough free space to ${what}.`);
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new ConvertError('permission-denied', `The app is not allowed to ${what}.`);
    case 'ENOENT':
    case 'ENOTDIR':
      return new ConvertError(
        'permission-denied',
        `The output folder is no longer available, so the app could not ${what}.`,
      );
    case 'EEXIST':
      return new ConvertError(
        'permission-denied',
        `Something is in the way, so the app could not ${what}.`,
      );
    default:
      return new ConvertError(
        fallback,
        `Could not ${what}: ${err instanceof Error ? err.message : String(err)}`,
      );
  }
}
