import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { REPO_ROOT } from '../helpers/paths.ts';

test('P-TRY-01 the try workflow runs only named test files and never puts an input in a script', async () => {
  const text = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'try.yml'), 'utf8');
  const workflow = parse(text) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: { try: { steps: { run?: string }[] } };
  };
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  for (const step of workflow.jobs.try.steps) assert.doesNotMatch(step.run ?? '', /\$\{\{/);

  const script = '../../scripts/try-tests.mjs';
  const { commandsFor } = (await import(script)) as {
    commandsFor(files: string[], name: string): string[][];
  };
  const [node, playwright] = commandsFor(
    ['tests/integration/office.test.ts', 'tests/e2e/app.spec.ts'],
    'I-OFF-02',
  );
  assert.ok(node?.includes('--test-name-pattern=I-OFF-02'));
  assert.equal(node?.at(-1), 'tests/integration/office.test.ts');
  assert.deepEqual(playwright?.slice(1), ['test', '--grep=I-OFF-02', 'tests/e2e/app.spec.ts']);
  for (const bad of [
    'scripts/fetch-engines.mjs',
    '../x.test.ts',
    'tests/../../x.test.ts',
    '--eval',
  ])
    assert.throws(() => commandsFor([bad], ''), /Not a test file/, bad);
  assert.throws(() => commandsFor([], ''), /at least one/);
});
