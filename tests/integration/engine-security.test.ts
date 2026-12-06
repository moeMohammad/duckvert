import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { runSoffice } from '../../src/converters/lib/office-run.ts';
import type { RunContext } from '../../src/converters/types.ts';
import { DownloadError, download } from '../../src/main/engines/libreoffice/download.ts';
import { createInstaller } from '../../src/main/engines/libreoffice/install.ts';
import { createLocator, probeVersion } from '../../src/main/engines/libreoffice/locate.ts';
import { createLibreOfficeManager } from '../../src/main/engines/libreoffice/manager.ts';
import { ensureOfflineProfile } from '../../src/main/engines/libreoffice/profile.ts';
import { FAKE_SOFFICE_SCRIPT } from '../helpers/fake-libreoffice.ts';
import { httpFixtureServer } from '../helpers/http-server.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { tempDir } from '../helpers/temp.ts';
import { candidatesNone } from './engine-security.helpers.ts';

const BODY = Buffer.from('LibreOffice package bytes '.repeat(4000));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test('S-10 a redirect to another host is accepted only if the hash matches; no credentials or cookies are sent', async (t) => {
  const seen: Record<string, string | undefined>[] = [];
  // Two "hosts": 127.0.0.1 redirects to localhost (a different host name).
  const server = createServer((req, res) => {
    seen.push({
      host: req.headers.host,
      cookie: req.headers.cookie,
      authorization: req.headers.authorization,
    });
    if (req.url === '/start') {
      res.writeHead(302, {
        Location: `http://localhost:${(server.address() as AddressInfo).port}/mirror`,
        'Set-Cookie': 'session=secret',
      });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.end(BODY);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const dir = await tempDir(t);
  await download({
    url: `http://127.0.0.1:${port}/start`,
    dest: join(dir, 'ok'),
    size: BODY.length,
    sha256: sha(BODY),
  });
  assert.ok(existsSync(join(dir, 'ok')));
  assert.ok(seen.some((s) => s.host?.startsWith('localhost')));
  assert.ok(seen.every((s) => s.cookie === undefined && s.authorization === undefined));
  await assert.rejects(
    download({
      url: `http://127.0.0.1:${port}/start`,
      dest: join(dir, 'bad'),
      size: BODY.length,
      sha256: 'e'.repeat(64),
    }),
    (e) => e instanceof DownloadError && e.reason === 'hash',
  );
  assert.ok(!existsSync(join(dir, 'bad')));
});

test('S-11 a private copy changed after install is detected and a reinstall is offered', {
  skip: process.platform === 'win32' ? 'POSIX script stands in for soffice' : false,
}, async (t) => {
  const dir = await tempDir(t);
  const server = createServer((_q, r) => {
    r.writeHead(200, { 'Content-Length': BODY.length });
    r.end(BODY);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const pinned = {
    version: '26.8.3',
    build: '26.8.3.1',
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/lo.tar.gz`,
    sha256: sha(BODY),
    size: BODY.length,
    fileName: 'lo.tar.gz',
  };
  const installer = createInstaller({
    pinned,
    userData: dir,
    platform: 'linux',
    extract: async (_a, target) => {
      const program = join(target, 'opt', 'libreoffice26.8', 'program');
      (await import('node:fs')).mkdirSync(program, { recursive: true });
      writeFileSync(join(program, 'soffice'), FAKE_SOFFICE_SCRIPT);
      chmodSync(join(program, 'soffice'), 0o755);
    },
    selfTest: async (bin) => (await probeVersion(bin)) ?? 'none',
  });
  const result = await installer.install(() => {}, new AbortController().signal);
  const locator = createLocator({
    ...candidatesNone(),
    privateRoot: join(dir, 'engines', 'libreoffice'),
    customPath: () => null,
    exists: (p) => p.startsWith(dir) && existsSync(p),
  });
  assert.equal((await locator.locate())?.source, 'private');
  writeFileSync(result.path, '#!/bin/sh\necho tampered\nexit 1\n');
  locator.clear();
  const needed: string[] = [];
  const manager = createLibreOfficeManager({
    locator,
    installer,
    pinned,
    profileDir: join(dir, 'p'),
    emit: (e) => needed.push(e.type),
    ffmpeg: { path: '', version: async () => null },
    settings: { customPath: () => null, setCustomPath: async () => {} },
    probe: probeVersion,
    onInstalled: () => {},
    onDeclined: () => {},
    officeBusy: () => false,
  });
  const status = await manager.status();
  assert.equal(status.libreoffice.state, 'missing');
  assert.ok(status.libreoffice.download);
  manager.requestInstall();
  assert.deepEqual(needed, ['needed']);
});

test('S-16 LibreOffice with the app profile makes no network request for a document with remote parts', async (t) => {
  const soffice = testSoffice();
  if (!soffice) {
    t.skip(NO_LIBREOFFICE);
    return;
  }
  const server = await httpFixtureServer();
  t.after(() => server.close());
  // Clear ambient proxy env vars so the control run connects directly to the local fixture server.
  const proxyKeys = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'http_proxy',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy',
  ];
  const savedProxy = proxyKeys.map((k) => [k, process.env[k]] as const);
  for (const k of proxyKeys) delete process.env[k];
  t.after(() => {
    for (const [k, v] of savedProxy) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  server.file('/style.css', Buffer.from('p { color: red }'));
  const dir = await tempDir(t);
  const html = join(dir, 'remote.html');
  writeFileSync(
    html,
    `<html><head><link rel="stylesheet" href="${server.url('/style.css')}"></head><body><p>Hello</p><img src="${server.url('/img.png')}"><iframe src="${server.url('/frame.html')}"></iframe><p style="background:url(${server.url('/bg.png')})">x</p></body></html>`,
  );
  const convert = async (profileDir: string, name: string) => {
    const staging = join(dir, name);
    mkdirSync(staging);
    const ctx: RunContext = {
      signal: new AbortController().signal,
      progress: () => {},
      log: () => {},
      spawned: () => {},
      engines: { ffmpeg: '', ffprobe: '', soffice, loProfileDir: profileDir },
      host: { printToPdf: async () => {} },
    };
    await runSoffice(ctx, {
      input: html,
      stagingDir: staging,
      filter: 'docx:MS Word 2007 XML',
      inFilter: 'HTML (StarWriter)',
      output: join(staging, 'out.docx'),
    });
  };
  const appProfile = join(dir, 'app-profile');
  await ensureOfflineProfile(appProfile);
  await convert(appProfile, 'a');
  assert.deepEqual(server.requests, [], 'the app profile let a request out');
  // The control: without the settings LibreOffice does fetch, so the server would have seen it.
  await convert(join(dir, 'fresh-profile'), 'b');
  assert.ok(server.requests.length > 0, 'control run made no request; the test cannot see one');
});
