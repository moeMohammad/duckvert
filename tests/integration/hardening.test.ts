// Security and robustness checks that need special conditions: no network, hostile files,
// symlinked folders, a full disk, a read-only /tmp, names that are not UTF-8. On Linux the
// conditions come from user namespaces (`unshare`), which need no root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { killTree } from '../../src/converters/lib/spawn.ts';
import { writeZip } from '../../src/converters/lib/zip.ts';
import { ffmpegLocation } from '../../src/main/engines/ffmpeg.ts';
import { inspectPaths } from '../../src/main/inspect.ts';
import { createWorkerPool } from '../../src/main/queue/worker-pool.ts';
import type { JobSpec } from '../../src/shared/jobs.ts';
import { fixture } from '../helpers/fixtures.ts';
import { nodeWorkerFork } from '../helpers/node-worker.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

const linux = process.platform === 'linux';
const canUnshare = linux && spawnSync('unshare', ['-rm', 'true']).status === 0;
const NO_UNSHARE = linux ? 'unshare (user namespaces) is not available' : 'Linux only';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

function spec(path: string, from: string, to: string, extra: Partial<JobSpec> = {}): JobSpec {
  return {
    op: 'convert',
    inputs: [{ path, format: from }],
    to,
    options: {},
    outputDir: null,
    ...extra,
  };
}

/** Runs tests/helpers/ns-child.ts inside a new user + mount (and optionally network) namespace. */
function inNamespace(
  setup: string,
  args: string[],
  opts: { network?: boolean; timeoutMs?: number } = {},
): { status: number | null; stdout: string; stderr: string } {
  const flags = opts.network === false ? '-rmn' : '-rm';
  const r = spawnSync(
    'unshare',
    [
      flags,
      'sh',
      '-ec',
      `${setup}\nexec "$0" "$@"`,
      process.execPath,
      join(REPO_ROOT, 'tests', 'helpers', 'ns-child.ts'),
      ...args,
    ],
    { encoding: 'utf8', timeout: opts.timeoutMs ?? 300_000, cwd: REPO_ROOT },
  );
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('S-08 with no network at all, a route of every converter still works', {
  skip: canUnshare ? false : NO_UNSHARE,
  timeout: 600_000,
}, async (t) => {
  const dir = await tempDir(t);
  const cases: [string, string, string][] = [
    ['gradient.png', 'png', 'webp'],
    ['clip.mp4', 'mp4', 'webm'],
    ['tone.wav', 'wav', 'mp3'],
    ['clip.mp4', 'mp4', 'gif'],
    ['text.pdf', 'pdf', 'png'],
    ['people.csv', 'csv', 'xlsx'],
    ['markup/doc.md', 'md', 'html'],
  ];
  const r = inNamespace('', ['convert', dir, JSON.stringify(cases)], { network: false });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const results = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '[]') as {
    name: string;
    status: string;
    error?: string;
  }[];
  assert.equal(results.length, cases.length);
  for (const x of results) assert.equal(x.status, 'done', `${x.name}: ${x.error}`);
  // Inside the namespace there is no interface but loopback: any connection attempt would have
  // failed the job, so these jobs made none that mattered to their result.
});

test('S-12 every hostile fixture fails cleanly or gives a safe output, in time, with bounded memory', {
  timeout: 600_000,
}, async (t) => {
  const dir = await tempDir(t);
  const zipBomb = join(dir, 'bomb.xlsx');
  const sheet = Buffer.alloc(80 * 1024 * 1024, 0x20);
  await writeZip(zipBomb, [
    { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
  const cases: [string, string, string][] = [
    [fixture('empty.png'), 'png', 'jpg'],
    [fixture('text-named.png'), 'png', 'jpg'],
    [fixture('png-named.jpg'), 'jpg', 'png'],
    [fixture('truncated.jpg'), 'jpg', 'png'],
    [fixture('bomb.png'), 'png', 'jpg'],
    [fixture('hostile.svg'), 'svg', 'png'],
    [fixture('damaged.mp4'), 'mp4', 'webm'],
    [fixture('playlist.ts'), 'ts', 'mp4'],
    [zipBomb, 'xlsx', 'csv'],
    [fixture('bomb.xml'), 'xml', 'json'],
  ];
  const forks = nodeWorkerFork();
  const pool = createWorkerPool({ fork: forks.fork, killTree: (pid) => killTree(pid) });
  t.after(() => pool.shutdown());
  for (const [src, from, to] of cases) {
    const work = join(dir, from + to + Math.random().toString(36).slice(2));
    mkdirSync(work);
    const input = join(work, `input.${src.split('.').pop()}`);
    copyFileSync(src, input);
    const started = Date.now();
    const job = await runJob(spec(input, from, to), await tempDir(t), { pool });
    const took = Date.now() - started;
    assert.ok(took < 60_000, `${src}: ${took} ms`);
    assert.ok(['done', 'failed'].includes(job.status), `${src}: ${job.status}`);
    if (job.status === 'failed')
      assert.ok(
        [
          'input-corrupt',
          'input-unreadable',
          'too-large',
          'engine-failed',
          'unsupported-route',
        ].includes(job.error?.code ?? ''),
        `${src}: ${job.error?.code}`,
      );
    // Nothing besides the input (and a finished output) is left behind.
    for (const f of readdirSync(work)) assert.ok(!f.startsWith('.duckvert-partial'), f);
    if (src.endsWith('playlist.ts') && job.status === 'done') {
      const out = readFileSync(job.outputs[0]?.path ?? '');
      assert.ok(!out.includes(Buffer.from('root:')), 'the playlist pulled in /etc/passwd');
    }
  }
  // Peak memory of every worker that ran (Linux reports it in /proc).
  if (linux)
    for (const c of forks.children) {
      if (!c.pid || !existsSync(`/proc/${c.pid}/status`)) continue;
      const kb = Number(
        /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${c.pid}/status`, 'utf8'))?.[1] ?? 0,
      );
      assert.ok(kb < 1.5 * 1024 * 1024, `worker peak ${Math.round(kb / 1024)} MB`);
    }
});

test('S-14 an output folder that is a symlink to a protected place fails with permission-denied', {
  skip: process.platform === 'win32' ? 'POSIX permissions' : isRoot ? 'running as root' : false,
}, async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'a.png');
  copyFileSync(fixture('gradient.png'), src);
  const protectedDir = process.platform === 'darwin' ? '/System' : '/usr';
  const link = join(dir, 'out');
  symlinkSync(protectedDir, link);
  const job = await runJob(spec(src, 'png', 'jpg', { outputDir: link }), await tempDir(t));
  assert.equal(job.status, 'failed');
  assert.equal(job.error?.code, 'permission-denied');
  assert.ok(!existsSync(join(protectedDir, 'a.jpg')));
  assert.deepEqual(readdirSync(dir).sort(), ['a.png', 'out']);
});

test('S-15 ffmpeg comes from the app, never from PATH', async (t) => {
  const dir = await tempDir(t);
  const fake = join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeFileSync(fake, '#!/bin/sh\necho PATH-FFMPEG\n', { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${process.platform === 'win32' ? ';' : ':'}${saved ?? ''}`;
  try {
    // A native path, so the prefix check below holds on Windows too.
    const resourcesPath = join(await tempDir(t), 'Duckvert', 'resources');
    for (const isPackaged of [false, true]) {
      const loc = ffmpegLocation({
        isPackaged,
        resourcesPath,
        appPath: REPO_ROOT,
        platform: process.platform,
        arch: process.arch,
      });
      assert.ok(!loc.ffmpeg.startsWith(dir));
      assert.ok(
        loc.ffmpeg.startsWith(isPackaged ? resourcesPath : join(REPO_ROOT, 'resources')),
        loc.ffmpeg,
      );
    }
  } finally {
    process.env.PATH = saved;
  }
  // The runners spawn whatever path the engines object carries, which main fills from
  // ffmpegLocation; a job therefore cannot reach the fake one even with it first on PATH.
  process.env.PATH = `${dir}${process.platform === 'win32' ? ';' : ':'}${saved ?? ''}`;
  try {
    const src = join(dir, 'clip.mp4');
    copyFileSync(fixture('clip.mp4'), src);
    const job = await runJob(spec(src, 'mp4', 'webm'), await tempDir(t));
    assert.equal(job.status, 'done', job.error?.message);
  } finally {
    process.env.PATH = saved;
  }
});

test('R-13 when the disk fills up, the job fails with disk-full and frees what it wrote', {
  skip: canUnshare ? false : NO_UNSHARE,
  timeout: 300_000,
}, async (t) => {
  const dir = await tempDir(t);
  const small = join(dir, 'small');
  mkdirSync(small);
  // A 3 MB file system: the 8000×8000 PNG (a few KB) fits, its 192 MB BMP does not.
  const run = spawnSync(
    'unshare',
    [
      '-rm',
      'sh',
      '-ec',
      'mount -t tmpfs -o size=3m tmpfs "$1"; shift; exec "$@"',
      'sh',
      small,
      process.execPath,
      join(REPO_ROOT, 'tests', 'helpers', 'ns-child.ts'),
      'disk-full',
      small,
      fixture('huge-8000.png'),
    ],
    { encoding: 'utf8', timeout: 240_000, cwd: REPO_ROOT },
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const result = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as {
    status: string;
    code?: string;
    left: string[];
  };
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'disk-full');
  assert.deepEqual(result.left, ['huge.png'], 'only the source remains on the full disk');
});

test('X-LNX-02 output is not staged in /tmp: conversions work with /tmp read-only', {
  // The test hides /tmp, which would hide a checkout that lives there too.
  skip: !canUnshare
    ? NO_UNSHARE
    : REPO_ROOT.startsWith('/tmp/')
      ? 'the repository is under /tmp, which this test replaces'
      : false,
  timeout: 300_000,
}, async () => {
  // The work folder must be outside /tmp, which is about to become read-only.
  const work = join(REPO_ROOT, '.cache', 'x-lnx-02');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    const cases: [string, string, string][] = [
      ['gradient.png', 'png', 'webp'],
      ['clip.mp4', 'mp4', 'webm'],
      ['text.pdf', 'pdf', 'png'],
      ['people.csv', 'csv', 'xlsx'],
    ];
    const r = spawnSync(
      'unshare',
      [
        '-rm',
        'sh',
        '-ec',
        'mount -t tmpfs -o ro tmpfs /tmp; exec "$@"',
        'sh',
        process.execPath,
        join(REPO_ROOT, 'tests', 'helpers', 'ns-child.ts'),
        'convert',
        work,
        JSON.stringify(cases),
      ],
      {
        encoding: 'utf8',
        timeout: 240_000,
        cwd: REPO_ROOT,
        env: { ...process.env, TMPDIR: '/tmp' },
      },
    );
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const results = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '[]') as {
      name: string;
      status: string;
      error?: string;
    }[];
    for (const x of results) assert.equal(x.status, 'done', `${x.name}: ${x.error}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('X-LNX-05 a name that is not valid UTF-8 is listed with a reason or converted, never a crash', {
  skip: linux ? false : 'Linux only (other systems store names as Unicode)',
}, async (t) => {
  const dir = await tempDir(t);
  const bad = Buffer.concat([
    Buffer.from(`${dir}/bad-`),
    Buffer.from([0xff, 0xfe]),
    Buffer.from('.png'),
  ]);
  writeFileSync(bad, readFileSync(fixture('gradient.png')));
  const result = await inspectPaths([dir]);
  assert.equal(result.files.length, 1);
  const f = result.files[0];
  assert.ok(f);
  if (f.format === null) assert.ok((f.reason ?? '').length > 5, 'a reason is given');
  else {
    const job = await runJob(spec(f.path, f.format, 'jpg'), await tempDir(t));
    assert.ok(['done', 'failed'].includes(job.status));
  }
});
