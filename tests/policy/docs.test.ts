import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DESCRIPTORS } from '../../src/converters/descriptors.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { sourceFiles } from './sources.ts';

test('P-DOC-01 every converter id appears in CONVERSIONS.md and IMPLEMENTATION.md section 6', () => {
  const conversions = readFileSync(join(REPO_ROOT, 'docs', 'CONVERSIONS.md'), 'utf8');
  const impl = readFileSync(join(REPO_ROOT, 'docs', 'IMPLEMENTATION.md'), 'utf8');
  const section6 = impl.slice(impl.indexOf('## 6. Converters'), impl.indexOf('## 7.'));
  for (const d of DESCRIPTORS) {
    assert.ok(conversions.includes(`\`${d.id}\``), `${d.id} missing from CONVERSIONS.md`);
    assert.ok(section6.includes(`\`${d.id}\``), `${d.id} missing from IMPLEMENTATION.md section 6`);
  }
});

test('P-ICO-01 every icon a component references exists in icons.tsx', () => {
  const icons = readFileSync(
    join(REPO_ROOT, 'src', 'renderer', 'src', 'components', 'icons.tsx'),
    'utf8',
  );
  const block = icons.slice(icons.indexOf('const PATHS'), icons.indexOf('} as const'));
  const defined = new Set([...block.matchAll(/^\s+([a-z]+):/gm)].map((m) => m[1]));
  assert.ok(defined.size >= 20);
  for (const f of sourceFiles('src/renderer')) {
    for (const m of f.text.matchAll(/<Icon\s+name="([a-z]+)"|\bicon:\s*'([a-z]+)'/g)) {
      const name = m[1] ?? m[2] ?? '';
      assert.ok(defined.has(name), `${f.rel} uses icon "${name}", which icons.tsx does not define`);
    }
  }
});

/** IDs named at the start of test titles in every test file, with "A-01/02" expanded. */
function testIdsInCode(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const files = [...sourceFiles('src'), ...sourceFiles('tests')].filter((f) =>
    /\.(test|spec)\.ts$/.test(f.rel),
  );
  const title =
    /\btest(?:\.skip|\.only|\.fixme)?\(\s*[`'"]([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+(?:\/\d+)*)/g;
  for (const f of files) {
    for (const m of f.text.matchAll(title)) {
      const raw = m[1] ?? '';
      const base = raw.replace(/-\d+(?:\/\d+)*$/, '');
      const numbers = raw.slice(base.length + 1).split('/');
      for (const n of numbers) {
        const id = `${base}-${n}`;
        out.set(id, [...(out.get(id) ?? []), f.rel]);
      }
    }
  }
  return out;
}

test('P-DOC-02 every planned test ID has a test, and every ID in a test name is planned', () => {
  const plan = readFileSync(join(REPO_ROOT, 'docs', 'TESTING.md'), 'utf8');
  const planned = new Set(
    [...plan.matchAll(/^\| ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+) \|/gm)].map((m) => m[1] ?? ''),
  );
  // Families declared without a list ("with IDs `U-ZIP-01…`") accept any number.
  const families = new Set(
    [...plan.matchAll(/`([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)-01…`/g)].map((m) => m[1] ?? ''),
  );
  const inCode = testIdsInCode();
  const missing = [...planned].filter((id) => !inCode.has(id)).sort();
  const unknown = [...inCode.keys()]
    .filter((id) => !planned.has(id) && !families.has(id.replace(/-\d+$/, '')))
    .sort();
  assert.deepEqual(unknown, [], 'test names with IDs that TESTING.md does not list');
  assert.deepEqual(missing, [], `${missing.length} planned test IDs have no test`);
});
