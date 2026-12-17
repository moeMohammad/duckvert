// Environment variables that let tests steer the app. Only DUCKVERT_USER_DATA is honoured in
// a packaged build; the others could redirect engine lookup, so they work unpackaged only.
export interface TestHooks {
  userData: string | null;
  libreoffice: { mode: 'missing' } | { mode: 'path'; path: string } | null;
  lockFile: string | null;
  /** DUCKVERT_TEST_SHELL=1: install the right-click entry from a development build. */
  shellIntegration: boolean;
  /**
   * DUCKVERT_TEST_UPDATE_URL (+ DUCKVERT_TEST_UPDATE_KEY, base64 SPKI): check this release
   * endpoint, with this public key, from a development build. Never honoured when packaged.
   */
  update: { apiUrl: string; publicKey: string | null } | null;
}

export function readTestHooks(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): TestHooks {
  const userData = nonEmpty(env.DUCKVERT_USER_DATA);
  if (isPackaged)
    return { userData, libreoffice: null, lockFile: null, shellIntegration: false, update: null };
  const updateUrl = nonEmpty(env.DUCKVERT_TEST_UPDATE_URL);
  const lo = nonEmpty(env.DUCKVERT_TEST_LO);
  return {
    userData,
    libreoffice:
      lo === null ? null : lo === 'missing' ? { mode: 'missing' } : { mode: 'path', path: lo },
    lockFile: nonEmpty(env.DUCKVERT_TEST_LOCK),
    shellIntegration: env.DUCKVERT_TEST_SHELL === '1',
    update:
      updateUrl === null
        ? null
        : { apiUrl: updateUrl, publicKey: nonEmpty(env.DUCKVERT_TEST_UPDATE_KEY) },
  };
}

function nonEmpty(value: string | undefined): string | null {
  return value !== undefined && value.trim() !== '' ? value : null;
}
