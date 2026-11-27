import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { dirname, posix } from 'node:path';
import { test } from 'node:test';
import { importsOf, packageName, type SourceFile, sourceFiles } from './sources.ts';

const files = sourceFiles();
// Main starts processes too (LibreOffice, reg.exe); it shares the one process module.
const SPAWN = 'src/converters/lib/spawn.ts';
const builtins = new Set(builtinModules);

function resolveRel(file: SourceFile, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  return posix.normalize(posix.join(dirname(file.rel).split('\\').join('/'), specifier));
}

function isNodeImport(spec: string): boolean {
  return spec.startsWith('node:') || builtins.has(packageName(spec) ?? '');
}

function area(rel: string): string {
  if (rel.startsWith('src/shared/')) return 'shared';
  if (
    /^src\/converters\/[^/]+\/descriptor\.ts$/.test(rel) ||
    rel === 'src/converters/descriptors.ts'
  ) {
    return 'descriptor';
  }
  if (rel === 'src/converters/types.ts') return 'converter-types';
  if (rel.startsWith('src/converters/')) return 'runner';
  if (rel.startsWith('src/worker/')) return 'worker';
  if (rel.startsWith('src/main/')) return 'main';
  if (rel.startsWith('src/preload/')) return 'preload';
  if (rel.startsWith('src/renderer/')) return 'renderer';
  return 'other';
}

function isDescriptorTarget(target: string): boolean {
  return (
    target === 'src/converters/descriptors.ts' ||
    target === 'src/converters/types.ts' ||
    /^src\/converters\/[^/]+\/descriptor\.ts$/.test(target)
  );
}

test('P-IMP-01 import boundaries from IMPLEMENTATION.md section 2 hold', () => {
  for (const file of files) {
    if (file.isTest) continue;
    const a = area(file.rel);
    for (const ref of importsOf(file.text)) {
      const target = resolveRel(file, ref.specifier);
      const spec = ref.specifier;
      const where = `${file.rel} → ${spec}`;
      switch (a) {
        case 'shared':
          assert.ok(target?.startsWith('src/shared/'), `shared imports only shared: ${where}`);
          break;
        case 'descriptor':
        case 'converter-types':
          assert.ok(
            target !== null && (target.startsWith('src/shared/') || isDescriptorTarget(target)),
            `descriptors import only shared: ${where}`,
          );
          break;
        case 'runner':
          assert.ok(packageName(spec) !== 'electron', `runners never import Electron: ${where}`);
          if (target) {
            assert.ok(
              target.startsWith('src/shared/') || target.startsWith('src/converters/'),
              `runners import shared and converters only: ${where}`,
            );
          }
          break;
        case 'worker':
          assert.ok(packageName(spec) !== 'electron', `worker does not import Electron: ${where}`);
          if (target) {
            assert.ok(
              target.startsWith('src/shared/') ||
                target.startsWith('src/converters/') ||
                target.startsWith('src/worker/'),
              `worker imports converters and shared only: ${where}`,
            );
          }
          break;
        case 'main':
          if (target) {
            assert.ok(
              target.startsWith('src/main/') ||
                target.startsWith('src/shared/') ||
                isDescriptorTarget(target) ||
                target === SPAWN,
              `main imports shared, descriptors, spawn.ts and main only: ${where}`,
            );
          }
          break;
        case 'preload':
          if (target)
            assert.ok(target.startsWith('src/shared/'), `preload imports shared only: ${where}`);
          break;
        case 'renderer':
          if (target) {
            assert.ok(
              target.startsWith('src/renderer/') ||
                target.startsWith('src/shared/') ||
                isDescriptorTarget(target),
              `renderer imports shared and descriptors only: ${where}`,
            );
          }
          break;
        default:
          break;
      }
    }
  }
});

test('P-IMP-02 renderer and shared never import node:* or electron', () => {
  for (const file of files) {
    if (file.isTest) continue;
    const a = area(file.rel);
    if (a !== 'renderer' && a !== 'shared' && a !== 'descriptor' && a !== 'converter-types')
      continue;
    for (const ref of importsOf(file.text)) {
      assert.ok(!isNodeImport(ref.specifier), `${file.rel} imports ${ref.specifier}`);
      assert.ok(packageName(ref.specifier) !== 'electron', `${file.rel} imports electron`);
    }
  }
});

test('P-IMP-03 main never imports runners', () => {
  for (const file of files) {
    if (area(file.rel) !== 'main' || file.isTest) continue;
    for (const ref of importsOf(file.text)) {
      const target = resolveRel(file, ref.specifier) ?? '';
      assert.ok(!target.endsWith('runners.ts'), `${file.rel} imports runners.ts`);
      assert.ok(!/\/run\.ts$/.test(target), `${file.rel} imports a run.ts`);
      assert.ok(
        !target.startsWith('src/converters/lib/') || target === SPAWN,
        `${file.rel} imports converter internals`,
      );
    }
  }
});
