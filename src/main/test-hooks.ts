// Environment variables that let tests steer the app. Only DUCKVERT_USER_DATA is honoured in
// a packaged build; the others could redirect engine lookup, so they work unpackaged only.
export interface TestHooks {
  userData: string | null;
  libreoffice: { mode: 'missing' } | { mode: 'path'; path: string } | null;
  lockFile: string | null;
  /** DUCKVERT_TEST_SHELL=1: install the right-click entry from a development build. */
  shellIntegration: boolean;
}

export function readTestHooks(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): TestHooks {
  const userData = nonEmpty(env.DUCKVERT_USER_DATA);
  if (isPackaged) return { userData, libreoffice: null, lockFile: null, shellIntegration: false };
  const lo = nonEmpty(env.DUCKVERT_TEST_LO);
  return {
    userData,
    libreoffice:
      lo === null ? null : lo === 'missing' ? { mode: 'missing' } : { mode: 'path', path: lo },
    lockFile: nonEmpty(env.DUCKVERT_TEST_LOCK),
    shellIntegration: env.DUCKVERT_TEST_SHELL === '1',
  };
}

function nonEmpty(value: string | undefined): string | null {
  return value !== undefined && value.trim() !== '' ? value : null;
}
