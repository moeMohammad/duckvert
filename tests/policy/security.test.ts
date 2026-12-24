import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { ALLOWED_DOWNLOAD_HOSTS } from '../../src/main/engines/lock.ts';
import { CONTENT_SECURITY_POLICY, MAIN_WEB_PREFERENCES } from '../../src/main/window-options.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { importsOf, sourceFiles, stripComments } from './sources.ts';

const nonTestSources = sourceFiles().filter((f) => !f.isTest);

const DOCUMENTED_CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'";

test('P-SEC-01 no shell, exec, eval or new Function in src', () => {
  const banned = [
    /shell:\s*true/,
    /child_process\.exec\(/,
    /\bexecSync\(/,
    /\bexecFile(Sync)?\(/,
    // A bare exec( call; RegExp.prototype.exec (written .exec) is fine.
    /(?<![.\w])exec\(/,
    /\beval\(/,
    /new Function\(/,
  ];
  for (const file of nonTestSources) {
    const code = stripComments(file.text);
    for (const pattern of banned) {
      assert.ok(!pattern.test(code), `${file.rel} matches ${pattern}`);
    }
  }
});

const CHILD_PROCESS_ALLOWED = ['src/converters/lib/spawn.ts'];

test('P-SEC-02 child_process is imported only by lib/spawn.ts', () => {
  for (const file of nonTestSources) {
    const uses = importsOf(file.text).some(
      (r) => r.specifier === 'node:child_process' || r.specifier === 'child_process',
    );
    if (uses)
      assert.ok(CHILD_PROCESS_ALLOWED.includes(file.rel), `${file.rel} imports child_process`);
  }
});

test('P-SEC-03 main window options equal the security checklist', () => {
  assert.equal(MAIN_WEB_PREFERENCES.contextIsolation, true);
  assert.equal(MAIN_WEB_PREFERENCES.sandbox, true);
  assert.equal(MAIN_WEB_PREFERENCES.nodeIntegration, false);
  assert.equal(MAIN_WEB_PREFERENCES.webSecurity, true);
  assert.equal(MAIN_WEB_PREFERENCES.webviewTag, false);
  assert.equal(MAIN_WEB_PREFERENCES.allowRunningInsecureContent, false);
  const main = readFileSync(join(REPO_ROOT, 'src/main/index.ts'), 'utf8');
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(main, /'will-navigate', \(event\) => event\.preventDefault\(\)/);
});

test('P-SEC-04 the CSP in index.html equals the documented policy', () => {
  const html = readFileSync(join(REPO_ROOT, 'src/renderer/index.html'), 'utf8');
  const m = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  assert.ok(m, 'CSP meta tag missing');
  assert.equal(m[1], DOCUMENTED_CSP);
  assert.equal(CONTENT_SECURITY_POLICY, DOCUMENTED_CSP);
});

test('P-SEC-05 electron-builder.yml sets every fuse to its documented value', () => {
  const config = parse(readFileSync(join(REPO_ROOT, 'electron-builder.yml'), 'utf8')) as {
    electronFuses: Record<string, boolean>;
  };
  const f = config.electronFuses;
  assert.equal(f.runAsNode, false);
  assert.equal(f.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(f.enableNodeCliInspectArguments, false);
  assert.equal(f.onlyLoadAppFromAsar, true);
  assert.equal(f.enableEmbeddedAsarIntegrityValidation, true);
});

// The LibreOffice and update downloader, and the update check (IMPLEMENTATION.md section 23).
const NETWORK_ALLOWED = ['src/main/engines/libreoffice/download.ts', 'src/main/update/release.ts'];

test('P-SEC-06 no network calls outside the downloader and the update check', () => {
  const banned = [/\bfetch\(/, /\bhttps?\.request\(/, /\bnet\.request\(/, /\bhttps?\.get\(/];
  for (const file of nonTestSources) {
    if (NETWORK_ALLOWED.includes(file.rel)) continue;
    const code = stripComments(file.text);
    for (const pattern of banned) assert.ok(!pattern.test(code), `${file.rel} matches ${pattern}`);
    for (const ref of importsOf(file.text)) {
      assert.ok(
        !['node:http', 'node:https', 'node:net', 'node:tls', 'http', 'https'].includes(
          ref.specifier,
        ),
        `${file.rel} imports ${ref.specifier}`,
      );
    }
  }
});

test('P-SEC-07 every download in engines.lock.json is allow-listed, hashed and sized', () => {
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'engines.lock.json'), 'utf8')) as Record<
    string,
    {
      platforms: Record<
        string,
        { version?: string; files?: unknown[]; url?: string; sha256?: string; size?: number }
      >;
      sources?: { version: string; fileName: string; url: string; sha256: string; size: number }[];
    }
  >;
  const buildHosts = new Set(['github.com', 'ffmpeg.martin-riedl.de', 'ffmpeg.org']);
  let count = 0;
  for (const [engine, entry] of Object.entries(lock)) {
    const hosts = engine === 'libreoffice' ? new Set(ALLOWED_DOWNLOAD_HOSTS) : buildHosts;
    for (const [platform, p] of Object.entries(entry.platforms)) {
      const files = (p.files ?? [p]) as { url: string; sha256: string; size: number }[];
      for (const f of files) {
        count++;
        const url = new URL(f.url);
        assert.equal(url.protocol, 'https:', `${engine}/${platform} is not HTTPS`);
        assert.ok(
          hosts.has(url.hostname),
          `${engine}/${platform} host ${url.hostname} not allowed`,
        );
        assert.match(f.sha256, /^[0-9a-f]{64}$/, `${engine}/${platform} hash`);
        assert.ok(Number.isInteger(f.size) && f.size > 0, `${engine}/${platform} size`);
      }
    }
    for (const s of entry.sources ?? []) {
      count++;
      const url = new URL(s.url);
      assert.equal(url.protocol, 'https:', `${engine}/source/${s.version} is not HTTPS`);
      assert.ok(
        hosts.has(url.hostname),
        `${engine}/source/${s.version} host ${url.hostname} not allowed`,
      );
      assert.match(s.sha256, /^[0-9a-f]{64}$/, `${engine}/source/${s.version} hash`);
      assert.ok(Number.isInteger(s.size) && s.size > 0, `${engine}/source/${s.version} size`);
      assert.ok(s.fileName.length > 0, `${engine}/source/${s.version} fileName`);
    }
  }
  const ffSources = new Set((lock.ffmpeg?.sources ?? []).map((s) => s.version));
  for (const [platform, p] of Object.entries(lock.ffmpeg?.platforms ?? {})) {
    assert.ok(
      p.version && ffSources.has(p.version),
      `ffmpeg/${platform} version ${p.version} has no matching GPL source entry in ffmpeg.sources`,
    );
  }
  assert.ok(count > 0);
});
