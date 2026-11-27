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
