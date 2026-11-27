import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures');
export const GENERATED_FIXTURES_DIR = join(FIXTURES_DIR, 'generated');
/** Real-world files with personal data (a phone photo with GPS, a workbook with names): git-ignored. */
export const LOCAL_FIXTURES_DIR = join(FIXTURES_DIR, 'local');
export const HELPERS_DIR = join(REPO_ROOT, 'tests', 'helpers');
