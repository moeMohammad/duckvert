// P-PKG: the installer configuration agrees with the code.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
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
    jobs: Record<string, { needs?: string; permissions?: { contents?: string } }>;
  };
  assert.deepEqual(parsed.on.push?.tags, ['v*']);
  assert.equal(parsed.permissions.contents, 'read');
  assert.equal(parsed.jobs.build?.permissions, undefined, 'only the publish job may write');
  assert.equal(parsed.jobs.publish?.permissions?.contents, 'write');
  // Nothing is built, so nothing is published, for a commit ci has not passed.
  assert.equal(parsed.jobs.build?.needs, 'ci-passed');
  assert.equal(parsed.jobs.publish?.needs, 'build');
  assert.match(workflow, /ci\.yml\/runs\?head_sha=\$GITHUB_SHA&status=success/);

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
  assert.match(workflow, /node scripts\/fetch-ffmpeg-sources\.mjs release/);
});

test('P-PKG-04 sharp-wasm staging finds its dependencies wherever npm put them', async () => {
  const script = '../../scripts/stage-sharp-wasm.mjs';
  const { stageSharpWasm } = (await import(script)) as {
    stageSharpWasm(root: string, dest: string): string[];
  };
  const write = (dir: string, pkg: object) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  };
  const wasm = {
    name: '@img/sharp-wasm32',
    version: '0.35.5',
    dependencies: { '@emnapi/runtime': '^1' },
  };
  const runtime = { name: '@emnapi/runtime', version: '1.11.3', dependencies: { tslib: '^2' } };
  const tslib = { name: 'tslib', version: '2.9.1' };
  for (const nested of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'duckvert-stage-'));
    try {
      const nm = join(root, 'node_modules');
      write(join(nm, '@img', 'sharp-wasm32'), wasm);
      const runtimeDir = nested
        ? join(nm, '@img', 'sharp-wasm32', 'node_modules', '@emnapi', 'runtime')
        : join(nm, '@emnapi', 'runtime');
      write(runtimeDir, runtime);
      write(join(nm, 'tslib'), tslib);
      const dest = join(root, 'out', 'sharp-wasm');
      assert.deepEqual(stageSharpWasm(root, dest), [
        '@emnapi/runtime',
        '@img/sharp-wasm32',
        'tslib',
      ]);
      for (const name of ['@img/sharp-wasm32', '@emnapi/runtime', 'tslib'])
        assert.ok(existsSync(join(dest, name, 'package.json')), `${name} (nested: ${nested})`);
      assert.deepEqual(readdirSync(join(dest, '@img', 'sharp-wasm32')), ['package.json']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('P-PKG-05 the release signs SHA256SUMS with a key that matches the app', async () => {
  const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(workflow, /UPDATE_SIGNING_KEY: \$\{\{ secrets\.UPDATE_SIGNING_KEY \}\}/);
  assert.match(workflow, /node scripts\/sign-checksums\.mjs release\/SHA256SUMS/);
  const script = '../../scripts/sign-checksums.mjs';
  const { appPublicKey, signChecksums } = (await import(script)) as {
    appPublicKey(): string;
    signChecksums(text: string, pem: string, pub: string): string;
  };
  const { UPDATE_PUBLIC_KEY } = await import('../../src/main/update/release.ts');
  assert.equal(appPublicKey(), UPDATE_PUBLIC_KEY);
  const { generateKeyPairSync } = await import('node:crypto');
  const pair = generateKeyPairSync('ed25519');
  const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pub = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  assert.equal(Buffer.from(signChecksums('x', pem, pub), 'base64').length, 64);
  assert.throws(() => signChecksums('x', pem, UPDATE_PUBLIC_KEY), /does not match/);
});
