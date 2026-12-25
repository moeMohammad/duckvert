import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../tests/helpers/temp.ts';
import { DEFAULT_SETTINGS, LAST_OPTIONS_CAP, routeKey, type Settings } from '../shared/settings.ts';
import { openSettingsStore, type SettingsFs } from './settings-store.ts';

test('U-SET-01 a missing file gives defaults', async (t) => {
  const dir = await tempDir(t);
  const store = await openSettingsStore({ dir });
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
});

test('U-SET-02 invalid JSON gives defaults and is kept as settings.json.bad', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(join(dir, 'settings.json'), '{ not json');
  const store = await openSettingsStore({ dir });
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
  assert.equal(readFileSync(join(dir, 'settings.json.bad'), 'utf8'), '{ not json');
  assert.equal(existsSync(join(dir, 'settings.json')), false);
});

test('U-SET-03 one invalid field falls back to its default and others are kept', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ theme: 'purple', onConflict: 'skip' }),
  );
  const store = await openSettingsStore({ dir });
  assert.equal(store.get().theme, 'system');
  assert.equal(store.get().onConflict, 'skip');
});

test('U-SET-04 unknown fields are dropped on save', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ theme: 'dark', mystery: 1 }));
  const store = await openSettingsStore({ dir });
  await store.set({ notifyOnFinish: false });
  const saved = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  assert.equal(saved.mystery, undefined);
  assert.equal(saved.theme, 'dark');
});

test('U-SET-05 a crash between write and rename leaves the old file intact', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ theme: 'dark' }));
  const crashing: SettingsFs = {
    readFile: (p, e) => fsp.readFile(p, e),
    writeFile: (p, d) => fsp.writeFile(p, d),
    rename: async (from, to) => {
      if (from.endsWith('.tmp')) throw new Error('power cut');
      await fsp.rename(from, to);
    },
    rm: (p, o) => fsp.rm(p, o),
    mkdir: (p, o) => fsp.mkdir(p, o),
  };
  const store = await openSettingsStore({ dir, fs: crashing, log: { warn: () => {} } });
  await store.set({ theme: 'light' });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')), { theme: 'dark' });
  assert.deepEqual(readdirSync(dir), ['settings.json']);
});

test('U-SET-06 a partial update merges and returns the full object', async (t) => {
  const dir = await tempDir(t);
  const store = await openSettingsStore({ dir });
  const r = await store.set({ theme: 'dark' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value, { ...DEFAULT_SETTINGS, theme: 'dark' });
});

test('U-SET-07 folder output without a folder is rejected', async (t) => {
  const dir = await tempDir(t);
  const store = await openSettingsStore({ dir });
  assert.equal((await store.set({ output: { mode: 'folder' } })).ok, false);
  assert.equal((await store.set({ output: { mode: 'folder', folder: 'relative' } })).ok, false);
  assert.ok((await store.set({ output: { mode: 'folder', folder: dir } })).ok);
});

test('U-SET-08 concurrency values outside the allowed range are clamped', async (t) => {
  const dir = await tempDir(t);
  const store = await openSettingsStore({ dir });
  const r = await store.set({ concurrency: { light: 99, heavy: 7 } });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value.concurrency, { light: 16, heavy: 2 });
  const r2 = await store.set({ concurrency: { light: 0, heavy: 0 } });
  if (r2.ok) assert.deepEqual(r2.value.concurrency, { light: 1, heavy: 1 });
});

test('U-SET-09 lastOptions is stored per route and capped at 200 entries', async (t) => {
  const dir = await tempDir(t);
  const store = await openSettingsStore({ dir });
  for (let i = 0; i < LAST_OPTIONS_CAP + 20; i++) {
    await store.rememberOptions(routeKey('convert', `f${i}`, 'jpg'), { quality: i });
  }
  const last = store.get().lastOptions;
  assert.equal(Object.keys(last).length, LAST_OPTIONS_CAP);
  assert.equal(last[routeKey('convert', 'f0', 'jpg')], undefined);
  assert.deepEqual(last[routeKey('convert', `f${LAST_OPTIONS_CAP + 19}`, 'jpg')], {
    quality: LAST_OPTIONS_CAP + 19,
  });
  const reopened = await openSettingsStore({ dir });
  assert.equal(Object.keys(reopened.get().lastOptions).length, LAST_OPTIONS_CAP);
});

test('U-SET-10 two quick saves end with the second value on disk', async (t) => {
  const dir = await tempDir(t);
  const store = await openSettingsStore({ dir });
  void store.set({ theme: 'dark' });
  void store.set({ theme: 'light' });
  await store.flush();
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).theme, 'light');
});

test('U-SET-11 at quit, a save still on its way to disk is written at once; nothing pending, nothing written', async (t) => {
  const dir = await tempDir(t);
  // The background save never finishes, as on a slow disk when the app quits.
  const stuck: SettingsFs = {
    readFile: (p, enc) => fsp.readFile(p, enc),
    writeFile: () => new Promise(() => {}),
    rename: (a, b) => fsp.rename(a, b),
    rm: (p, o) => fsp.rm(p, o),
    mkdir: (p, o) => fsp.mkdir(p, o),
  };
  const store = await openSettingsStore({ dir, fs: stuck });
  store.saveNowIfPending();
  assert.equal(existsSync(join(dir, 'settings.json')), false, 'nothing to save yet');
  void store.set({ onConflict: 'skip' });
  await new Promise((r) => setTimeout(r, 10));
  store.saveNowIfPending();
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).onConflict, 'skip');
  assert.deepEqual(
    readdirSync(dir).filter((n) => n.endsWith('.tmp')),
    [],
    'the synchronous save leaves no temporary file',
  );
});

test('U-SET-12 every change is announced once with the new settings; a refused one is not', async (t) => {
  const seen: Settings[] = [];
  const store = await openSettingsStore({ dir: await tempDir(t), onChange: (s) => seen.push(s) });
  await store.set({ theme: 'dark' });
  assert.deepEqual(seen, [{ ...DEFAULT_SETTINGS, theme: 'dark' }]);
  await store.rememberOptions(routeKey('convert', 'png', 'jpg'), { quality: 5 });
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1], store.get());
  assert.equal((await store.set({ output: { mode: 'folder' } })).ok, false);
  assert.equal(seen.length, 2);
});
