// I-UPD: the updater against a local release server, with the real downloader and verification.
// No test reaches GitHub; the server plays the release API and its download links.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { download } from '../../src/main/engines/libreoffice/download.ts';
import { createUpdater } from '../../src/main/update/updater.ts';
import type { InstallKind } from '../../src/shared/update.ts';
import { httpFixtureServer } from '../helpers/http-server.ts';
import { tempDir } from '../helpers/temp.ts';

async function releaseServer(t: { after(fn: () => unknown): void }, tamper = false) {
  const server = await httpFixtureServer();
  t.after(() => server.close());
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const installer = Buffer.from('pretend NSIS installer '.repeat(5000));
  const name = 'Duckvert-9.9.9-x64.exe';
  const sums = `${createHash('sha256').update(installer).digest('hex')}  ${name}\n`;
  server.file(`/dl/${name}`, tamper ? Buffer.concat([installer, Buffer.from('!')]) : installer);
  server.file('/dl/SHA256SUMS', Buffer.from(sums));
  server.file(
    '/dl/SHA256SUMS.sig',
    Buffer.from(sign(null, Buffer.from(sums), privateKey).toString('base64')),
  );
  const size = installer.length + (tamper ? 1 : 0);
  server.file(
    '/latest',
    Buffer.from(
      JSON.stringify({
        tag_name: 'v9.9.9',
        html_url: server.url('/page'),
        assets: [
          { name, browser_download_url: server.url(`/dl/${name}`), size },
          { name: 'SHA256SUMS', browser_download_url: server.url('/dl/SHA256SUMS'), size: 1 },
          {
            name: 'SHA256SUMS.sig',
            browser_download_url: server.url('/dl/SHA256SUMS.sig'),
            size: 1,
          },
        ],
      }),
    ),
  );
  return {
    server,
    installer,
    name,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

function updater(dir: string, r: Awaited<ReturnType<typeof releaseServer>>) {
  const applied: [InstallKind, string][] = [];
  const u = createUpdater({
    current: '1.0.0',
    install: { kind: 'nsis' },
    fetch: globalThis.fetch,
    apiUrl: r.server.url('/latest'),
    publicKey: r.publicKey,
    allowHttp: true,
    target: (_kind, name) => join(dir, name),
    download: (req) => download({ ...req, retries: 0 }),
    apply: async (kind, file) => {
      applied.push([kind, file]);
    },
    busy: () => false,
    emit: () => {},
    log: () => {},
    now: () => Date.now(),
    setTimer: () => ({ cancel: () => {} }),
  });
  return { u, applied };
}

test('I-UPD-01 a signed update is found, downloaded, verified and handed to the installer', async (t) => {
  const r = await releaseServer(t);
  // Not created yet, as in a real user data folder: the downloader has to make it.
  const dir = join(await tempDir(t), 'updates');
  const { u, applied } = updater(dir, r);
  const s = await u.check();
  assert.equal(s.state, 'available');
  assert.equal(s.latest, '9.9.9');
  await u.install();
  const file = join(dir, r.name);
  assert.deepEqual(applied, [['nsis', file]]);
  assert.deepEqual(readFileSync(file), r.installer);
  // The release API was asked like a browser asks a public page: no credentials or cookies.
  const api = r.server.requests.find((q) => q.url === '/latest');
  assert.equal(api?.headers.authorization, undefined);
  assert.equal(api?.headers.cookie, undefined);
});

test('I-UPD-02 an installer that does not match the signed checksum is never installed', async (t) => {
  const r = await releaseServer(t, true);
  const dir = await tempDir(t);
  const { u, applied } = updater(dir, r);
  await u.check();
  await assert.rejects(u.install());
  assert.deepEqual(applied, []);
  assert.equal(existsSync(join(dir, r.name)), false, 'the bad file is not left as the final name');
  assert.equal(u.status().state, 'error');
});
