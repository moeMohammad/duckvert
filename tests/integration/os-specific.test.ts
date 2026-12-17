// Windows and macOS checks. They run in CI on those systems and are skipped elsewhere.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectPaths } from '../../src/main/inspect.ts';
import { hideFolder } from '../../src/main/platform-files.ts';
import { createMacIntegration, workflowPath } from '../../src/main/shell-integration/macos.ts';
import { createWindowsIntegration, VERB_KEY } from '../../src/main/shell-integration/windows.ts';
import type { JobSpec } from '../../src/shared/jobs.ts';
import { fixture } from '../helpers/fixtures.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

const win = process.platform === 'win32' ? false : 'Windows only';
const mac = process.platform === 'darwin' ? false : 'macOS only';
const system32 = (exe: string) => `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\${exe}`;

const toJpg = (path: string): JobSpec => ({
  op: 'convert',
  inputs: [{ path, format: 'png' }],
  to: 'jpg',
  options: {},
  outputDir: null,
});

test('X-WIN-01 drive letters, backslashes, UNC shares and paths over 260 characters convert', {
  skip: win,
}, async (t) => {
  const dir = await tempDir(t);
  let deep = dir;
  while (deep.length < 300) deep = join(deep, 'a-rather-long-folder-name');
  mkdirSync(deep, { recursive: true });
  const long = join(deep, 'image.png');
  copyFileSync(fixture('gradient.png'), long);
  const a = await runJob(toJpg(long), await tempDir(t));
  assert.equal(a.status, 'done', a.error?.message);
  assert.ok(existsSync(join(deep, 'image.jpg')));
  // The same folder through its drive's administrative share: \\localhost\C$\…
  const unc = `\\\\localhost\\${dir[0]}$${dir.slice(2)}`;
  if (existsSync(unc)) {
    const src = join(unc, 'share.png');
    copyFileSync(fixture('gradient.png'), src);
    const b = await runJob(toJpg(src), await tempDir(t));
    assert.equal(b.status, 'done', b.error?.message);
  } else t.diagnostic('the administrative share is not reachable here; UNC part not run');
});

test('X-WIN-03 the staging folder has the hidden attribute', { skip: win }, async (t) => {
  const dir = join(await tempDir(t), '.duckvert-partial-test');
  mkdirSync(dir);
  await hideFolder(dir);
  const r = spawnSync(system32('attrib.exe'), [dir], { encoding: 'utf8' });
  assert.match(r.stdout.slice(0, 20), /H/);
});

test('X-WIN-04 the registry entry is written under HKCU and taken out again', {
  skip: win,
}, async () => {
  const w = createWindowsIntegration({ env: process.env, execPath: process.execPath });
  try {
    await w.install();
    assert.equal((await w.status()).enabled, true);
    assert.equal(spawnSync(system32('reg.exe'), ['query', VERB_KEY]).status, 0);
  } finally {
    await w.uninstall();
  }
  assert.equal((await w.status()).enabled, false);
  assert.notEqual(spawnSync(system32('reg.exe'), ['query', VERB_KEY]).status, 0);
});

test('X-WIN-06 a file locked by another program fails with a clear message', {
  skip: win,
}, async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'locked.png');
  copyFileSync(fixture('gradient.png'), src);
  // PowerShell keeps the file open with no sharing until it is stopped.
  const holder = spawn('powershell.exe', [
    '-NoProfile',
    '-Command',
    `$f=[IO.File]::Open('${src.replace(/'/g, "''")}','Open','ReadWrite','None'); Write-Output locked; Start-Sleep 60`,
  ]);
  const exited = new Promise((r) => holder.once('exit', r));
  try {
    await new Promise((r) => holder.stdout?.once('data', r));
    const job = await runJob(toJpg(src), await tempDir(t));
    assert.equal(job.status, 'failed');
    assert.ok(
      ['input-unreadable', 'permission-denied'].includes(job.error?.code ?? ''),
      job.error?.code,
    );
    assert.ok((job.error?.message ?? '').length > 10);
  } finally {
    // The lock must be gone before the temp folder is removed, or Windows refuses (EBUSY).
    holder.kill();
    await exited;
  }
});

test('X-WIN-07 a name that differs only in case counts as taken', { skip: win }, async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'photo.png');
  copyFileSync(fixture('gradient.png'), src);
  writeFileSync(join(dir, 'PHOTO.JPG'), 'existing');
  const job = await runJob(toJpg(src), await tempDir(t));
  assert.equal(job.status, 'done');
  assert.ok(
    readdirSync(dir).some((n) => /^photo \(1\)\.jpg$/i.test(n)),
    readdirSync(dir).join(),
  );
});

test('X-MAC-03 NFD names from the file system match NFC names from the UI', {
  skip: mac,
}, async (t) => {
  const dir = await tempDir(t);
  const nfc = 'café.png'.normalize('NFC');
  copyFileSync(fixture('gradient.png'), join(dir, nfc.normalize('NFD')));
  const listed = (await inspectPaths([dir])).files[0];
  assert.ok(listed);
  assert.equal(listed.name.normalize('NFC'), nfc);
  // The path as the UI holds it (NFC) still reaches the file.
  const job = await runJob(toJpg(join(dir, nfc)), await tempDir(t));
  assert.equal(job.status, 'done', job.error?.message);
  assert.ok(readdirSync(dir).some((n) => n.normalize('NFC') === 'café.jpg'));
});

test('X-MAC-04 the Quick Action is written to Library/Services and removed', {
  skip: mac,
}, async (t) => {
  // A throw-away home: the test must not touch the runner's own Services folder.
  const home = await tempDir(t);
  const m = createMacIntegration({ home, execPath: process.execPath });
  await m.install();
  const root = workflowPath(home);
  assert.ok(existsSync(root));
  const lint = spawnSync(
    'plutil',
    ['-lint', `${root}/Contents/Info.plist`, `${root}/Contents/document.wflow`],
    { encoding: 'utf8' },
  );
  assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  await m.uninstall();
  assert.equal(existsSync(root), false);
});
