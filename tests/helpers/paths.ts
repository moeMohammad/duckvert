import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures');
export const GENERATED_FIXTURES_DIR = join(FIXTURES_DIR, 'generated');
export const HELPERS_DIR = join(REPO_ROOT, 'tests', 'helpers');
