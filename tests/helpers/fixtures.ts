import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_DIR, GENERATED_FIXTURES_DIR } from './paths.ts';

/** Absolute path of a fixture: committed ones first, then generated ones. */
export function fixture(name: string): string {
  for (const dir of [FIXTURES_DIR, GENERATED_FIXTURES_DIR]) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Fixture "${name}" is missing. Run "npm run fixtures" to generate fixtures, or add the committed file.`,
  );
}

export function hasFixture(name: string): boolean {
  return [FIXTURES_DIR, GENERATED_FIXTURES_DIR].some((dir) => existsSync(join(dir, name)));
}
