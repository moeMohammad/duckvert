// The LibreOffice the tests use: DUCKVERT_TEST_SOFFICE if set, else a system install that can
// really convert (an install with only the core package cannot open any document).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemCandidates } from '../../src/main/engines/libreoffice/candidates.ts';
import { defaultBinaryIn } from '../../src/main/engines/libreoffice/install.ts';
import { sofficeConvertArgs } from '../../src/shared/soffice.ts';
import { REPO_ROOT } from './paths.ts';

let cached: string | null | undefined;

function works(soffice: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-lo-check-'));
  try {
    writeFileSync(join(dir, 'a.txt'), 'check\n');
    const r = spawnSync(
      soffice,
      sofficeConvertArgs({
        profileDir: join(dir, 'p'),
        filter: 'pdf',
        outDir: dir,
        input: join(dir, 'a.txt'),
        platform: process.platform,
      }),
      {
        timeout: 120_000,
      },
    );
    return r.status === 0 && existsSync(join(dir, 'a.pdf'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Null when there is none, so the test skips. With DUCKVERT_REQUIRE_LIBREOFFICE (CI installs
 * LibreOffice) that is an error instead: a run that skipped every Office test must not pass.
 */
export function testSoffice(): string | null {
  const soffice = findSoffice();
  if (!soffice && process.env.DUCKVERT_REQUIRE_LIBREOFFICE)
    throw new Error('LibreOffice is required here, but none was found that can convert a file.');
  return soffice;
}

function findSoffice(): string | null {
  if (cached !== undefined) return cached;
  const devCopy = join(REPO_ROOT, '.cache', 'lo', 'engines', 'libreoffice');
  const findPrivate = defaultBinaryIn(process.platform);
  const dev = existsSync(devCopy)
    ? readdirSync(devCopy)
        .map((v) => findPrivate(join(devCopy, v)))
        .filter((p): p is string => p !== null && existsSync(p))
    : [];
  const candidates = [
    process.env.DUCKVERT_TEST_SOFFICE,
    ...dev,
    ...systemCandidates({
      platform: process.platform,
      env: process.env,
      home: homedir(),
      listDir: (d) => (existsSync(d) ? readdirSync(d) : []),
    }),
  ].filter((p): p is string => Boolean(p) && existsSync(p as string));
  cached = candidates.find((p) => works(p)) ?? null;
  return cached;
}

export const NO_LIBREOFFICE =
  'LibreOffice is not available here (or cannot open documents); set DUCKVERT_TEST_SOFFICE or run the [slow] install test with DUCKVERT_LO_CACHE=.cache/lo';
