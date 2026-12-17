import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../helpers/paths.ts';
import { importsOf, packageName, sourceFiles } from './sources.ts';

// Changing either list needs the user's approval (AGENTS.md, "Dependencies").
const APPROVED_DEPENDENCIES = [
  '@cantoo/pdf-lib',
  '@hyzyla/pdfium',
  'fast-xml-parser',
  'markdown-it',
  'react',
  'react-dom',
  'sharp',
  'yaml',
];
// sharp's WebAssembly build, used on Linux (src/worker/native-hook.ts). sharp 0.35 no longer
// depends on it, so it is listed here to stay installed.
const APPROVED_OPTIONAL_DEPENDENCIES = ['@img/sharp-wasm32'];
const APPROVED_DEV_DEPENDENCIES = [
  '@biomejs/biome',
  '@playwright/test',
  '@types/node',
  '@types/react',
  '@types/react-dom',
  'electron',
  'electron-builder',
  'electron-vite',
  'typescript',
  'vite',
];

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

test('P-DEP-01 dependencies equal the approved lists exactly', () => {
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), APPROVED_DEPENDENCIES);
  assert.deepEqual(Object.keys(pkg.optionalDependencies).sort(), APPROVED_OPTIONAL_DEPENDENCIES);
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), APPROVED_DEV_DEPENDENCIES);
});

test('P-DEP-02 every dependency version is exact', () => {
  const all = { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.devDependencies };
  for (const [name, version] of Object.entries(all)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name}@${version} is not an exact version`);
  }
});

test('P-DEP-03 source files import only declared packages', () => {
  const allowed = new Set([...Object.keys(pkg.dependencies), 'electron']);
  const builtins = new Set(builtinModules);
  for (const file of sourceFiles()) {
    for (const ref of importsOf(file.text)) {
      const name = packageName(ref.specifier);
      if (name === null || builtins.has(name)) continue;
      // Type-only imports of build tools are erased and never shipped.
      if (ref.typeOnly && Object.hasOwn(pkg.devDependencies, name)) continue;
      if (file.isTest && Object.hasOwn(pkg.devDependencies, name)) continue;
      assert.ok(
        allowed.has(name),
        `${file.rel} imports "${ref.specifier}", which is not a dependency`,
      );
    }
  }
});
