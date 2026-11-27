import assert from 'node:assert/strict';
import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeEngineCommand } from '../../../tests/helpers/fake-engine.ts';
import { processAlive, waitFor } from '../../../tests/helpers/process.ts';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { ConvertError, type ErrorCode } from '../../shared/jobs.ts';
import {
  cleanEnv,
  killTreeArgs,
  mapEngineError,
  mergeEnv,
  type RunOptions,
  run,
  runWith,
  type SpawnFn,
  STDERR_MAX_LINE_CHARS,
  STDERR_TAIL_LINES,
  spawnOptionsFor,
} from './spawn.ts';

const POSIX_ONLY = { skip: process.platform === 'win32' ? 'POSIX only' : false };

function runFake(args: string[], options?: RunOptions) {
  const { command, args: full } = fakeEngineCommand(args);
  return run(command, full, options);
}

async function rejectsWith(promise: Promise<unknown>, code: ErrorCode): Promise<ConvertError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof ConvertError, `expected ConvertError, got ${String(err)}`);
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`expected rejection with ${code}`);
}

/** Collects stdout lines and lets a test wait for one that matches. */
function stdoutLines() {
  let buffer = '';
  const lines: string[] = [];
  return {
    lines,
    onStdout(text: string) {
      buffer += text;
      const parts = buffer.split('\n');
      buffer = parts.pop() ?? '';
      lines.push(...parts);
    },
    find(prefix: string): string | undefined {
      return lines.find((l) => l.startsWith(prefix));
    },
  };
}

test('U-SPN-01 arguments with shell metacharacters arrive unchanged', async () => {
  const tricky = [
    'has space',
    'double"quote',
    "single'quote",
    '$HOME',
    '`whoami`',
    'a;b',
    'a&b',
    '%PATH%',
    'line\nbreak',
    'back\\slash\\',
    '',
    'ünïcødé 🦆',
  ];
  const result = await runFake(['--echo-args', ...tricky], { captureStdout: true });
  assert.deepEqual(JSON.parse(result.stdout), ['--echo-args', ...tricky]);
});

test('U-SPN-02 spawn options never enable a shell', async () => {
  for (const platform of ['linux', 'darwin', 'win32'] as const) {
    const o = spawnOptionsFor(platform);
    assert.ok(o.shell === false || o.shell === undefined, `${platform}: shell`);
    assert.deepEqual(o.stdio, ['ignore', 'pipe', 'pipe'], `${platform}: stdio`);
    assert.equal(o.windowsHide, true, `${platform}: windowsHide`);
    assert.equal(o.detached, platform !== 'win32', `${platform}: detached`);
  }

  const seen: SpawnOptions[] = [];
  const spy: SpawnFn = (command, args, options) => {
    seen.push(options);
    return nodeSpawn(command, args, options);
  };
  const { command, args } = fakeEngineCommand(['--print', 'ok']);
  await runWith(spy, command, args);
  assert.equal(seen.length, 1);
  const used = seen[0];
  assert.ok(used);
  assert.ok(used.shell === false || used.shell === undefined);
  assert.deepEqual(used.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(used.detached, process.platform !== 'win32');
});

test('U-SPN-03 non-zero exit rejects with engine-failed and the last stderr lines', async () => {
  const err = await rejectsWith(
    runFake(['--stderr', 'first line', '--stderr', 'the real problem', '--exit', '3']),
    'engine-failed',
  );
  assert.match(err.message, /exited with code 3/);
  assert.match(err.message, /the real problem/);
});

test('U-SPN-03 errorCode sets the fallback and stderr patterns override it', async () => {
  await rejectsWith(runFake(['--exit', '1'], { errorCode: 'input-corrupt' }), 'input-corrupt');
  await rejectsWith(
    runFake(['--stderr', 'out.mp4: No space left on device', '--exit', '1']),
    'disk-full',
  );
});

test('U-SPN-04 a missing executable rejects with engine-missing', async (t) => {
  const dir = await tempDir(t);
  await rejectsWith(run(join(dir, 'no-such-engine'), ['--version']), 'engine-missing');
});

test(
  'U-SPN-04 a file that is not executable rejects with engine-missing',
  POSIX_ONLY,
  async (t) => {
    const dir = await tempDir(t);
    const file = join(dir, 'not-executable');
    await writeFile(file, '#!/bin/sh\necho hi\n');
    await chmod(file, 0o644);
    await rejectsWith(run(file, []), 'engine-missing');
  },
);

test('U-SPN-05 abort kills the child and its grandchild', async () => {
  const controller = new AbortController();
  const out = stdoutLines();
  let childPid = 0;
  let grandchildPid = 0;
  const promise = runFake(['--spawn-child', '--sleep', '10000'], {
    signal: controller.signal,
    onSpawn(pid) {
      childPid = pid;
    },
    onStdout(text) {
      out.onStdout(text);
      const line = out.find('child-pid=');
      if (line && !grandchildPid) {
        grandchildPid = Number(line.slice('child-pid='.length));
        controller.abort();
      }
    },
  });
  await rejectsWith(promise, 'cancelled');
  assert.ok(childPid > 0 && grandchildPid > 0);
  assert.ok(await waitFor(() => !processAlive(childPid), 2000), 'child still running');
  assert.ok(await waitFor(() => !processAlive(grandchildPid), 2000), 'grandchild still running');
});

test('U-SPN-05 killTreeArgs uses taskkill /T /F on Windows only', () => {
  assert.deepEqual(killTreeArgs(1234, 'win32', 'C:\\Windows'), {
    command: 'C:\\Windows\\System32\\taskkill.exe',
    args: ['/PID', '1234', '/T', '/F'],
  });
  assert.equal(killTreeArgs(1234, 'linux'), null);
  assert.equal(killTreeArgs(1234, 'darwin'), null);
});

test('U-SPN-06 a child that ignores SIGTERM is force-killed', async () => {
  const controller = new AbortController();
  let childPid = 0;
  const promise = runFake(['--ignore-term', '--print', 'ready', '--sleep', '10000'], {
    signal: controller.signal,
    onSpawn(pid) {
      childPid = pid;
    },
    onStdout(text) {
      if (text.includes('ready')) controller.abort();
    },
  });
  await rejectsWith(promise, 'cancelled');
  assert.ok(await waitFor(() => !processAlive(childPid), 2000), 'child still running');
});

test('U-SPN-07 time limit expiry kills the tree and rejects with timeout', async () => {
  const out = stdoutLines();
  let childPid = 0;
  const err = await rejectsWith(
    runFake(['--spawn-child', '--sleep', '5000'], {
      timeoutMs: 500,
      onSpawn(pid) {
        childPid = pid;
      },
      onStdout: out.onStdout,
    }),
    'timeout',
  );
  assert.match(err.message, /did not finish/);
  const line = out.find('child-pid=');
  assert.ok(line, 'grandchild PID was not printed before the time limit');
  const grandchildPid = Number(line.slice('child-pid='.length));
  assert.ok(await waitFor(() => !processAlive(childPid), 2000), 'child still running');
  assert.ok(await waitFor(() => !processAlive(grandchildPid), 2000), 'grandchild still running');
});

test('U-SPN-08 50 MB on stderr neither blocks the child nor grows the tail', async () => {
  const many = Array.from({ length: 300 }, (_, i) => ['--stderr', `line ${i}`]).flat();
  const result = await runFake(['--stderr-bytes', String(50 * 1024 * 1024), ...many]);
  assert.equal(result.code, 0);
  assert.equal(result.stderrTail.length, STDERR_TAIL_LINES);
  assert.equal(result.stderrTail.at(-1), 'line 299');
  assert.equal(result.stderrTail[0], 'line 100');
  const total = result.stderrTail.reduce((n, l) => n + l.length, 0);
  assert.ok(total <= STDERR_TAIL_LINES * (STDERR_MAX_LINE_CHARS + 4), `tail holds ${total} chars`);
});

test('U-SPN-08 a stderr line without a newline is cut, not buffered whole', async () => {
  const lines: string[] = [];
  const result = await runFake(['--stderr-bytes', String(1024 * 1024)], {
    onStderrLine: (l) => lines.push(l),
  });
  assert.equal(result.stderrTail.length, 1);
  assert.ok((result.stderrTail[0] ?? '').length <= STDERR_MAX_LINE_CHARS + 4);
  assert.deepEqual(lines, result.stderrTail);
});

test('U-SPN-09 the PID is reported before any output is read', async () => {
  let reported: number | undefined;
  let aliveAtSpawn = false;
  const pidKnownAtOutput: boolean[] = [];
  await runFake(['--print', 'one', '--stderr', 'two', '--print', 'three'], {
    onSpawn(pid) {
      reported = pid;
      aliveAtSpawn = processAlive(pid);
    },
    onStdout() {
      pidKnownAtOutput.push(reported !== undefined);
    },
    onStderrLine() {
      pidKnownAtOutput.push(reported !== undefined);
    },
  });
  assert.ok(reported !== undefined && Number.isInteger(reported) && reported > 0);
  assert.ok(aliveAtSpawn);
  assert.ok(pidKnownAtOutput.length > 0);
  assert.ok(pidKnownAtOutput.every(Boolean));
});

test('U-SPN-10 cleanEnv drops Electron and Node variables', () => {
  const env = cleanEnv({
    PATH: '/usr/bin',
    HOME: '/home/u',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    ELECTRON_ENABLE_LOGGING: '1',
    NODE_OPTIONS: '--require x',
    NODE_PATH: '/x',
    node_options: '--require y',
    UNDEFINED_VALUE: undefined,
  });
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/u' });
});

test('U-SPN-10 mergeEnv overrides and deletes, case-insensitively on Windows', () => {
  assert.deepEqual(mergeEnv({ A: '1', B: '2' }, { A: 'x', B: undefined, C: '3' }, 'linux'), {
    A: 'x',
    C: '3',
  });
  assert.deepEqual(mergeEnv({ Path: 'old', a: '1' }, { PATH: 'new', A: '2' }, 'linux'), {
    Path: 'old',
    PATH: 'new',
    a: '1',
    A: '2',
  });
  assert.deepEqual(
    mergeEnv({ Path: 'old', Temp: 't' }, { PATH: 'new', TEMP: undefined }, 'win32'),
    {
      PATH: 'new',
    },
  );
});

test('U-SPN-10 the child does not see ELECTRON_RUN_AS_NODE or NODE_OPTIONS', async (t) => {
  const saved = {
    ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
    NODE_OPTIONS: process.env.NODE_OPTIONS,
    DUCKVERT_SPN_KEEP: process.env.DUCKVERT_SPN_KEEP,
    DUCKVERT_SPN_DROP: process.env.DUCKVERT_SPN_DROP,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.ELECTRON_RUN_AS_NODE = '1';
  process.env.NODE_OPTIONS = '--no-warnings';
  process.env.DUCKVERT_SPN_KEEP = 'kept';
  process.env.DUCKVERT_SPN_DROP = 'dropped';

  const result = await run(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
    { captureStdout: true, env: { DUCKVERT_SPN_ADDED: 'added', DUCKVERT_SPN_DROP: undefined } },
  );
  const childEnv: unknown = JSON.parse(result.stdout);
  assert.ok(typeof childEnv === 'object' && childEnv !== null);
  const keys = Object.keys(childEnv).map((k) => k.toUpperCase());
  assert.ok(!keys.includes('ELECTRON_RUN_AS_NODE'));
  assert.ok(!keys.includes('NODE_OPTIONS'));
  assert.ok(!keys.includes('DUCKVERT_SPN_DROP'));
  assert.ok(keys.includes('DUCKVERT_SPN_KEEP'));
  assert.ok(keys.includes('DUCKVERT_SPN_ADDED'));
});

test('U-SPN-11 stdin is closed, so a child reading it gets EOF at once', async () => {
  const result = await runFake(['--read-stdin'], { captureStdout: true, timeoutMs: 1500 });
  assert.equal(result.stdout.trim(), 'stdin-bytes=0');
});

test('U-SPN-12 mapEngineError maps known engine messages', () => {
  const cases: [string, ErrorCode][] = [
    ['av_interleaved_write_frame(): No space left on device', 'disk-full'],
    ['out.webm: Permission denied', 'permission-denied'],
    ['Error: EACCES: open /x', 'permission-denied'],
    ['Error: EPERM: operation not permitted', 'permission-denied'],
    ['in.mp4: Invalid data found when processing input', 'input-corrupt'],
    ['[mov,mp4] moov atom not found', 'input-corrupt'],
    ['[in#0 @ 0x1] Error opening input: Invalid argument', 'input-corrupt'],
    ["Unknown encoder 'libfoo'", 'engine-failed'],
    ['Encoder not found', 'engine-failed'],
  ];
  for (const [line, code] of cases) {
    assert.equal(mapEngineError(['noise', line], 'timeout'), code, line);
  }
  assert.equal(mapEngineError(['something else'], 'input-unreadable'), 'input-unreadable');
  assert.equal(mapEngineError([], 'engine-failed'), 'engine-failed');
  assert.equal(
    mapEngineError(['Error opening output file: Invalid argument'], 'engine-failed'),
    'engine-failed',
  );
});

test('U-SPN-13 an already-aborted signal rejects without spawning', async () => {
  let spawned = 0;
  const spy: SpawnFn = (command, args, options) => {
    spawned++;
    return nodeSpawn(command, args, options);
  };
  const { command, args } = fakeEngineCommand(['--print', 'x']);
  await rejectsWith(runWith(spy, command, args, { signal: AbortSignal.abort() }), 'cancelled');
  assert.equal(spawned, 0);
});

test('U-SPN-13 aborting after completion changes nothing', async () => {
  const controller = new AbortController();
  const result = await runFake(['--print', 'done'], { signal: controller.signal });
  controller.abort();
  assert.equal(result.code, 0);
});

test('U-SPN-14 captured stdout is capped and flagged as truncated', async () => {
  const lines = Array.from({ length: 50 }, (_, i) => [
    '--print',
    `row ${i}`.padEnd(99, '.'),
  ]).flat();
  const full = await runFake(lines, { captureStdout: true });
  assert.equal(full.stdoutTruncated, false);
  assert.equal(full.stdout.split('\n').length, 51);

  let seen = '';
  const capped = await runFake(lines, {
    captureStdout: true,
    maxStdoutBytes: 1000,
    onStdout: (t) => {
      seen += t;
    },
  });
  assert.equal(capped.stdoutTruncated, true);
  assert.ok(Buffer.byteLength(capped.stdout) <= 1000);
  assert.equal(seen, full.stdout, 'onStdout still receives everything');

  const none = await runFake(['--print', 'x']);
  assert.equal(none.stdout, '');
});

test('U-SPN-15 allowExitCodes accepts listed non-zero codes', async () => {
  const result = await runFake(['--exit', '1'], { allowExitCodes: [0, 1] });
  assert.equal(result.code, 1);
  await rejectsWith(runFake(['--exit', '2'], { allowExitCodes: [0, 1] }), 'engine-failed');
});

test('U-SPN-16 stderr lines split on \\r as well as \\n', async () => {
  const lines: string[] = [];
  await runFake(['--stderr', 'frame=1\rframe=2\r\nlast'], { onStderrLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ['frame=1', 'frame=2', 'last']);
});

test('U-SPN-17 a throwing callback kills the child and rejects with its error', async () => {
  let childPid = 0;
  await assert.rejects(
    runFake(['--print', 'hello', '--sleep', '10000'], {
      onSpawn(pid) {
        childPid = pid;
      },
      onStdout() {
        throw new Error('callback broke');
      },
    }),
    /callback broke/,
  );
  assert.ok(await waitFor(() => !processAlive(childPid), 2000), 'child still running');
});
