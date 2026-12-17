// P-PKG: the installer configuration agrees with the code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { readableFormats } from '../../src/main/shell-integration/catalogue.ts';
import { VERB_KEY } from '../../src/main/shell-integration/windows.ts';
import { FORMATS } from '../../src/shared/formats.ts';
import { REPO_ROOT } from '../helpers/paths.ts';

interface Assoc {
  ext: string[];
  mimeType?: string;
  rank?: string;
  role?: string;
}

const config = parse(readFileSync(join(REPO_ROOT, 'electron-builder.yml'), 'utf8')) as {
  mac: { fileAssociations?: Assoc[] };
  linux: { fileAssociations?: Assoc[] };
  win: { fileAssociations?: Assoc[] };
  fileAssociations?: Assoc[];
  nsis: { include?: string; artifactName?: string };
  appImage?: { artifactName?: string };
  dmg?: { artifactName?: string };
};

test('P-PKG-01 "Open With" lists every readable format, never as the default, and not on Windows', () => {
  const expected = readableFormats().map((id) =>
    [...(FORMATS[id]?.extensions ?? [])].sort().join(','),
  );
  for (const platform of ['mac', 'linux'] as const) {
    const list = config[platform].fileAssociations ?? [];
    assert.deepEqual(
      list.map((a) => [...a.ext].sort().join(',')).sort(),
      [...expected].sort(),
      `${platform}: regenerate fileAssociations from the catalogue`,
    );
    for (const a of list) {
      assert.equal(a.rank, 'Alternate', a.ext.join(','));
      assert.equal(a.role, 'Viewer');
      assert.ok(a.mimeType, `${a.ext.join(',')} needs a MIME type for the Linux desktop file`);
    }
  }
  // electron-builder's NSIS association makes the app the default handler: not wanted.
  assert.equal(config.win.fileAssociations, undefined);
  assert.equal(config.fileAssociations, undefined);
});

test('P-PKG-02 the Windows uninstaller removes the right-click key the app writes', () => {
  assert.equal(config.nsis.include, 'resources/build/installer.nsh');
  const nsh = readFileSync(join(REPO_ROOT, config.nsis.include ?? ''), 'utf8');
  const key = VERB_KEY.replace(/^HKCU\\/, '');
  assert.ok(nsh.includes(`DeleteRegKey HKCU "${key}"`), nsh);
  assert.match(nsh, /!macro customUnInstall[\s\S]*!macroend/);
});

test('P-PKG-03 the release workflow publishes the installers electron-builder names', () => {
  const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  const parsed = parse(workflow) as {
    on: { push?: { tags?: string[] } };
    permissions: { contents?: string };
    jobs: Record<string, { permissions?: { contents?: string } }>;
  };
  assert.deepEqual(parsed.on.push?.tags, ['v*']);
  assert.equal(parsed.permissions.contents, 'read');
  assert.equal(parsed.jobs.build?.permissions, undefined, 'only the publish job may write');
  assert.equal(parsed.jobs.publish?.permissions?.contents, 'write');

  // The workflow spells each name with a shell variable, install-local.mjs with a JS template.
  const name = (pattern: string | undefined, arch: string, ext: string, version: string) => {
    const vars: Record<string, string> = { productName: 'Duckvert', version, arch, ext };
    return (pattern ?? '').replace(/\$\{(\w+)\}/g, (m, key: string) => vars[key] ?? m);
  };
  const targets = [
    [config.nsis.artifactName, 'x64', 'exe'],
    [config.appImage?.artifactName, 'x86_64', 'AppImage'],
    [config.dmg?.artifactName, 'arm64', 'dmg'],
  ] as const;
  for (const [pattern, arch, ext] of targets) {
    assert.ok(pattern, `${ext}: set artifactName in electron-builder.yml`);
    assert.ok(
      workflow.includes(`"${name(pattern, arch, ext, '$version')}"`),
      `${ext} not published`,
    );
  }
  const installer = readFileSync(join(REPO_ROOT, 'scripts', 'install-local.mjs'), 'utf8');
  assert.ok(
    installer.includes(`\`${name(config.nsis.artifactName, 'x64', 'exe', `\${version}`)}\``),
  );
});
