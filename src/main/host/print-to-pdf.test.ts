import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tempDir } from '../../../tests/helpers/temp.ts';
import type { PageSetup, RunRequest } from '../../converters/types.ts';
import { checkPrintCall } from './print-call.ts';
import {
  createPrintHost,
  isAllowedPrintRequest,
  PRINT_WEB_PREFERENCES,
  type PrintOptions,
  type PrintWindow,
  printOptions,
} from './print-to-pdf.ts';

const PAGE: PageSetup = { pageSize: 'A4', landscape: false, marginMm: 20, printBackground: true };

test('U-PRT-01 window options: sandbox on, scripts off, no preload, separate in-memory session', () => {
  const p = PRINT_WEB_PREFERENCES as Record<string, unknown>;
  assert.equal(p.sandbox, true);
  assert.equal(p.javascript, false);
  assert.equal(p.contextIsolation, true);
  assert.equal(p.nodeIntegration, false);
  assert.equal(p.webviewTag, false);
  assert.equal(p.webSecurity, true);
  assert.equal('preload' in p, false);
  assert.equal(typeof p.partition, 'string');
  assert.ok(!String(p.partition).startsWith('persist:'), 'the partition must not be persisted');
  assert.notEqual(p.partition, '');
});

test('U-PRT-02 request filter: only file: URLs inside the allowed folders, after .. and symlinks', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'src');
  const outside = join(dir, 'outside');
  mkdirSync(join(src, 'img'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(src, 'img', 'a.png'), 'x');
  writeFileSync(join(outside, 'secret.txt'), 'x');
  const url = (p: string) => pathToFileURL(p).href;
  const ok = (u: string, type = 'image') =>
    isAllowedPrintRequest({ url: u, resourceType: type }, [src]);
  assert.equal(ok(url(join(src, 'page.html')), 'mainFrame'), true);
  assert.equal(ok(url(join(src, 'img', 'a.png'))), true);
  assert.equal(ok(url(src)), true, 'the folder itself');
  assert.equal(ok(url(join(src, '..a.png'))), true, 'a name that starts with two dots');
  assert.equal(ok(url(dir)), false, 'the parent folder');
  assert.equal(ok(url(join(outside, 'secret.txt'))), false);
  assert.equal(ok(`${url(src)}/../outside/secret.txt`), false);
  for (const u of [
    'http://127.0.0.1/x.png',
    'https://example.com/x.png',
    'ws://127.0.0.1/',
    'ftp://example.com/x',
    'blob:file:///x',
    'chrome://settings',
    'file://server/share/x.png',
  ])
    assert.equal(ok(u), false, u);
  assert.equal(ok('data:image/png;base64,AAAA'), true, 'an inline image');
  assert.equal(ok('data:text/html,<p>x</p>', 'mainFrame'), false, 'data: navigation');
  assert.equal(ok('data:text/html,<p>x</p>', 'subFrame'), false, 'a data: frame');
  if (process.platform !== 'win32') {
    symlinkSync(outside, join(src, 'link'));
    assert.equal(ok(url(join(src, 'link', 'secret.txt'))), false, 'symlink escape');
    assert.equal(ok(url(join(src, 'link', 'missing.txt'))), false, 'missing file via symlink');
  }
  assert.equal(
    isAllowedPrintRequest({ url: url(join(outside, 'secret.txt')), resourceType: 'image' }, [
      src,
      outside,
    ]),
    true,
  );
  assert.equal(ok('not a url'), false);
});

function fakeWindow(
  log: string[],
  opts: { hang?: boolean; delayMs?: number } = {},
): () => PrintWindow {
  let n = 0;
  return () => {
    const id = ++n;
    log.push(`create ${id}`);
    return {
      allowFolders: (f) => log.push(`allow ${id} ${f.length}`),
      load: async (u) => {
        log.push(`load ${id} ${u.slice(u.lastIndexOf('/') + 1)}`);
        if (opts.hang) await new Promise(() => {});
        await new Promise((r) => setTimeout(r, opts.delayMs ?? 5));
        log.push(`loaded ${id} ${u.slice(u.lastIndexOf('/') + 1)}`);
      },
      print: async () => new Uint8Array([37, 80, 68, 70]),
      destroy: () => log.push(`destroy ${id}`),
    };
  };
}

test('U-PRT-03 calls are serialised: two requests never load at the same time', async () => {
  const log: string[] = [];
  const written: string[] = [];
  const host = createPrintHost({
    createWindow: fakeWindow(log, { delayMs: 20 }),
    writeFile: async (p) => void written.push(p),
  });
  await Promise.all([
    host.printToPdf('/s/a.html', '/s/a.pdf', PAGE, ['/s']),
    host.printToPdf('/s/b.html', '/s/b.pdf', PAGE, ['/s']),
  ]);
  const loads = log.filter((l) => l.startsWith('load') || l.startsWith('loaded'));
  assert.deepEqual(loads, ['load 1 a.html', 'loaded 1 a.html', 'load 1 b.html', 'loaded 1 b.html']);
  assert.deepEqual(written, ['/s/a.pdf', '/s/b.pdf']);
  assert.equal(log.filter((l) => l.startsWith('create')).length, 1, 'one window is reused');
});

test('U-PRT-04 a page that never finishes loading times out, and the next call gets a fresh window', async () => {
  const log: string[] = [];
  let hang = true;
  const make = fakeWindow(log, { hang: true });
  const ok = fakeWindow(log);
  const host = createPrintHost({
    createWindow: () => (hang ? make() : ok()),
    writeFile: async () => {},
    timeoutMs: 50,
  });
  await assert.rejects(host.printToPdf('/s/a.html', '/s/a.pdf', PAGE, ['/s']), /too long/);
  assert.ok(log.includes('destroy 1'));
  hang = false;
  await host.printToPdf('/s/b.html', '/s/b.pdf', PAGE, ['/s']);
  assert.ok(log.includes('loaded 1 b.html'));
});

test('U-PRT-05 page setup maps to printToPDF arguments', () => {
  const o: PrintOptions = printOptions({
    pageSize: 'Letter',
    landscape: true,
    marginMm: 25.4,
    printBackground: false,
  });
  assert.deepEqual(o, {
    pageSize: 'Letter',
    landscape: true,
    printBackground: false,
    margins: { top: 1, bottom: 1, left: 1, right: 1 },
  });
  assert.deepEqual(printOptions({ ...PAGE, marginMm: -3 }).margins, {
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  });
});

const req = (staging: string, input: string): RunRequest => ({
  op: 'convert',
  inputs: [{ path: input, format: 'md' }],
  to: 'pdf',
  options: {},
  stagingDir: staging,
  baseName: 'a',
});

test('U-PRT-06 main checks print calls against the job: page and PDF paths, page setup, allowed folders', () => {
  const staging = resolve('/dest/.duckvert-partial-1');
  const input = resolve('/docs/a.md');
  const r = req(staging, input);
  const staged = checkPrintCall([join(staging, 'page.html'), join(staging, 'a.pdf'), PAGE], r);
  assert.ok(staged.ok);
  if (staged.ok) assert.deepEqual(staged.folders, [staging, resolve('/docs')]);
  const html = req(staging, resolve('/docs/a.html'));
  const direct = checkPrintCall([resolve('/docs/a.html'), join(staging, 'a.pdf'), PAGE], html);
  assert.ok(direct.ok);
  if (direct.ok) assert.deepEqual(direct.folders, [resolve('/docs')]);
  const dotted = [join(staging, '..page.html'), join(staging, '..a.pdf'), PAGE];
  assert.equal(checkPrintCall(dotted, r).ok, true, 'names that start with two dots');
  const bad: [unknown[], RegExp][] = [
    [[resolve('/etc/passwd'), join(staging, 'a.pdf'), PAGE], /neither/],
    [[join(staging, 'page.html'), resolve('/dest/a.pdf'), PAGE], /staging/],
    [[join(staging, 'page.html'), join(staging, 'a.exe'), PAGE], /staging/],
    [[join(staging, 'page.html'), join(staging, '..', 'a.pdf'), PAGE], /staging/],
    [
      [join(staging, 'page.html'), join(staging, 'a.pdf'), { ...PAGE, pageSize: 'B0' }],
      /page setup/,
    ],
    [
      [join(staging, 'page.html'), join(staging, 'a.pdf'), { ...PAGE, marginMm: 900 }],
      /page setup/,
    ],
    [['page.html', join(staging, 'a.pdf'), PAGE], /Bad arguments/],
    [[1, 2, 3], /Bad arguments/],
  ];
  for (const [args, re] of bad) {
    const c = checkPrintCall(args, r);
    assert.equal(c.ok, false, JSON.stringify(args));
    if (!c.ok) assert.match(c.error, re);
  }
  assert.equal(
    checkPrintCall([join(staging, 'page.html'), join(staging, 'a.pdf'), PAGE], null).ok,
    false,
  );
});
