import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { DESCRIPTORS } from '../../src/converters/descriptors.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { SHARP_CONVERTERS } from '../helpers/sharp-converters.ts';
import { importsOf, sourceFiles } from './sources.ts';

const files = new Map(sourceFiles().map((f) => [f.rel, f]));

/** Whether a source file loads sharp, itself or through the files it imports. */
function loadsSharp(rel: string, seen = new Set<string>()): boolean {
  if (seen.has(rel)) return false;
  seen.add(rel);
  const file = files.get(rel);
  assert.ok(file, `${rel} not found`);
  return importsOf(file.text).some((ref) => {
    if (ref.typeOnly) return false;
    if (ref.specifier === 'sharp') return true;
    if (!ref.specifier.startsWith('.')) return false;
    return loadsSharp(posix.join(posix.dirname(rel), ref.specifier), seen);
  });
}

test('P-WSM-01 the WebAssembly suite covers every converter that uses sharp', () => {
  const using = DESCRIPTORS.map((d) => d.id).filter((id) =>
    loadsSharp(`src/converters/${id}/run.ts`),
  );
  assert.deepEqual([...SHARP_CONVERTERS].sort(), using.sort());
  const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const script = scripts['test:integration:wasm'] ?? '';
  for (const name of ['image', 'pdf', 'compress', 'pipeline', 'hardening', 'routes'])
    assert.ok(script.includes(`tests/integration/${name}.test.ts`), `${name}.test.ts is not run`);
});
