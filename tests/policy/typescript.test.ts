import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importsOf, sourceFiles, stripComments } from './sources.ts';

// node --test runs these files without a build step, so they must use erasable syntax only.
// The rule covers every .ts file in src (main and renderer logic are unit-tested too); .tsx is bundled only.
const files = sourceFiles().filter((f) => f.rel.endsWith('.ts'));

test('P-TS-01 no enum, no parameter properties, only .ts relative imports', () => {
  for (const file of files) {
    const code = stripComments(file.text);
    assert.ok(!/(^|\s)(const\s+)?enum\s+\w+\s*\{/m.test(code), `${file.rel} uses an enum`);
    assert.ok(
      !/constructor\s*\([^)]*\b(public|private|protected|readonly)\s+\w+/.test(code),
      `${file.rel} uses parameter properties`,
    );
    for (const ref of importsOf(file.text)) {
      if (ref.specifier.startsWith('.')) {
        assert.match(
          ref.specifier,
          /\.(ts|tsx|css|json)$/,
          `${file.rel} imports "${ref.specifier}" without .ts`,
        );
      }
    }
  }
});
