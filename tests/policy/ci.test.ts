// P-CI: the workflows run what a change needs, and never less.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { REPO_ROOT } from '../helpers/paths.ts';

interface Scope {
  tests: boolean;
  libreoffice: boolean;
}

test('P-CI-01 only prose skips the tests, and anything unknown runs everything', async () => {
  const script = '../../scripts/ci-scope.mjs';
  const { scopeFor } = (await import(script)) as { scopeFor(files: string[] | null): Scope };
  const all = { tests: true, libreoffice: true };
  assert.deepEqual(scopeFor(null), all);
  assert.deepEqual(scopeFor([]), all);
  assert.deepEqual(scopeFor(Array.from({ length: 300 }, (_, i) => `docs/${i}.md`)), all);
  assert.deepEqual(scopeFor(['README.md', 'docs/TESTING.md']), {
    tests: false,
    libreoffice: false,
  });
  // Markdown that is test input, and every other file, is not prose.
  for (const file of [
    'tests/fixtures/markup/doc.md',
    'src/shared/formats.ts',
    'LICENSE',
    'biome.json',
    '.github/workflows/release.yml',
  ])
    assert.equal(scopeFor(['README.md', file]).tests, true, file);
  for (const file of [
    'engines.lock.json',
    'package.json',
    'src/main/engines/libreoffice/install.ts',
    'src/converters/lib/spawn.ts',
    'tests/slow/libreoffice.slow.test.ts',
    '.github/workflows/ci.yml',
    '.github/actions/setup/action.yml',
  ])
    assert.deepEqual(scopeFor([file]), all, file);
  assert.equal(scopeFor(['src/renderer/src/app.tsx']).libreoffice, false);
});

test('P-CI-02 a failed scope job runs the tests instead of skipping them', () => {
  const ci = parse(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')) as {
    jobs: Record<string, { needs?: string; if?: string }>;
  };
  for (const [job, output] of [
    ['test', 'tests'],
    ['libreoffice-install', 'libreoffice'],
  ] as const) {
    assert.equal(ci.jobs[job]?.needs, 'scope');
    // An empty output (the scope job failed) is not 'false', and !cancelled() lets the job start.
    assert.equal(
      ci.jobs[job]?.if,
      `\${{ !cancelled() && needs.scope.outputs.${output} != 'false' }}`,
    );
  }
});

test('P-CI-03 the workflows that install LibreOffice fail when the tests cannot find it', () => {
  const read = (name: string) =>
    parse(readFileSync(join(REPO_ROOT, '.github', 'workflows', name), 'utf8')) as {
      jobs: Record<string, { env?: Record<string, string> }>;
    };
  const variable = 'DUCKVERT_REQUIRE_LIBREOFFICE';
  assert.equal(read('ci.yml').jobs.test?.env?.[variable], '1');
  assert.match(read('try.yml').jobs.try?.env?.[variable] ?? '', /inputs\.libreoffice && '1'/);
});
