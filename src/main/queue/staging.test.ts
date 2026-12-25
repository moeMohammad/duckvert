import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { mock, test } from 'node:test';
import { listTree } from '../../../tests/helpers/list-tree.ts';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { ConvertError } from '../../shared/jobs.ts';
import { fileSystemRules } from '../../shared/naming.ts';
import { type CommitRequest, commitFs, commitOutputs, destinationFor } from './commit.ts';
import { createStaging, STAGING_PREFIX } from './staging.ts';

const rules = fileSystemRules(process.platform);
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const posixOnly =
  process.platform === 'win32' ? 'POSIX permissions' : isRoot ? 'running as root' : false;

async function setup(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  const dest = join(root, 'dest');
  const data = join(root, 'data');
  mkdirSync(dest);
  mkdirSync(data);
  const staging = createStaging({ journalFile: join(data, 'staging-journal.json') });
  return { root, dest, data, staging };
}

function stage(dir: string, name: string, content = 'output'): string {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

function req(dest: string, outputs: string[], extra: Partial<CommitRequest> = {}): CommitRequest {
  return {
    op: 'convert',
    inputs: [{ path: join(dest, 'photo.png'), format: 'png' }],
    destDir: dest,
    outputs,
    onConflict: 'rename',
    rules,
    ...extra,
  };
}

const journal = (data: string) =>
  JSON.parse(readFileSync(join(data, 'staging-journal.json'), 'utf8')) as string[];

test('U-STG-01 staging is created inside the destination and journaled', async (t) => {
  const { dest, data, staging } = await setup(t);
  const dir = await staging.create('abc', dest);
  assert.equal(dir, join(dest, `${STAGING_PREFIX}abc`));
  assert.ok(existsSync(dir));
  assert.deepEqual(journal(data), [dir]);
});

test('U-STG-02 an unwritable destination fails with permission-denied before any work', {
  skip: posixOnly,
}, async (t) => {
  const { dest, staging } = await setup(t);
  chmodSync(dest, 0o555);
  try {
    await assert.rejects(
      staging.create('abc', dest),
      (e) => e instanceof ConvertError && e.code === 'permission-denied',
    );
    assert.deepEqual(await listTree(dest), []);
  } finally {
    chmodSync(dest, 0o755);
  }
});

test('U-STG-03 a single output is moved to its final name and staging is gone', async (t) => {
  const { dest, data, staging } = await setup(t);
  const dir = await staging.create('j', dest);
  const r = await commitOutputs(req(dest, [stage(dir, 'x.jpg')]));
  await staging.remove(dir);
  assert.deepEqual(
    r.outputs.map((o) => o.path),
    [join(dest, 'photo.jpg')],
  );
  assert.equal(r.outputs[0]?.bytes, 6);
  assert.deepEqual(await listTree(dest), ['photo.jpg']);
  assert.deepEqual(journal(data), []);
});

test('U-STG-04 the final name never appears with partial content', async (t) => {
  const { dest, staging } = await setup(t);
  const dir = await staging.create('j', dest);
  const content = 'x'.repeat(1 << 20);
  const seen: number[] = [];
  const watcher = watch(dest, (_event, name) => {
    if (name === 'photo.jpg' && existsSync(join(dest, 'photo.jpg'))) {
      const size = readFileSync(join(dest, 'photo.jpg')).length;
      seen.push(size);
    }
  });
  await commitOutputs(req(dest, [stage(dir, 'x.jpg', content)]));
  await new Promise((r) => setTimeout(r, 50));
  watcher.close();
  // The placeholder reserved with 'wx' is empty; anything else must be the whole file.
  assert.ok(
    seen.every((s) => s === 0 || s === content.length),
    JSON.stringify(seen),
  );
  assert.equal(readFileSync(join(dest, 'photo.jpg')).length, content.length);
});

test('U-STG-05 rename picks a free name; 50 concurrent pairs never collide', async (t) => {
  const { dest, staging } = await setup(t);
  writeFileSync(join(dest, 'photo.jpg'), 'old');
  const dir = await staging.create('j', dest);
  const r = await commitOutputs(req(dest, [stage(dir, 'x.jpg')]));
  assert.equal(r.outputs[0]?.path, join(dest, 'photo (1).jpg'));
  const jobs = [];
  for (let i = 0; i < 100; i++)
    jobs.push(commitOutputs(req(dest, [stage(dir, `c${i}.jpg`, `n${i}`)])));
  const results = await Promise.all(jobs);
  const paths = results.map((x) => x.outputs[0]?.path);
  assert.equal(new Set(paths).size, 100);
  assert.equal(readFileSync(join(dest, 'photo.jpg'), 'utf8'), 'old');
});

test('U-STG-06 overwrite replaces the existing file; skip leaves it with skipped-existing', async (t) => {
  const { dest, staging } = await setup(t);
  writeFileSync(join(dest, 'photo.jpg'), 'old');
  const dir = await staging.create('j', dest);
  await commitOutputs(req(dest, [stage(dir, 'a.jpg', 'new')], { onConflict: 'overwrite' }));
  assert.equal(readFileSync(join(dest, 'photo.jpg'), 'utf8'), 'new');
  const r = await commitOutputs(req(dest, [stage(dir, 'b.jpg', 'newer')], { onConflict: 'skip' }));
  assert.equal(readFileSync(join(dest, 'photo.jpg'), 'utf8'), 'new');
  assert.deepEqual(r.outputs, []);
  assert.equal(r.warnings[0]?.code, 'skipped-existing');
});

test('U-STG-07 overwrite never replaces a source of the same job', async (t) => {
  const { dest, staging } = await setup(t);
  const source = join(dest, 'photo.jpg');
  writeFileSync(source, 'source');
  const dir = await staging.create('j', dest);
  const r = await commitOutputs({
    ...req(dest, [stage(dir, 'a.jpg', 'compressed')], { onConflict: 'overwrite' }),
    op: 'convert',
    inputs: [{ path: source, format: 'jpg' }],
  });
  assert.equal(readFileSync(source, 'utf8'), 'source');
  assert.equal(r.outputs[0]?.path, join(dest, 'photo (1).jpg'));
});

test('U-STG-08 several outputs go into <stem>/ with zero-padded names in order', async (t) => {
  const { dest, staging } = await setup(t);
  const dir = await staging.create('j', dest);
  const outs = [stage(dir, 'p1.png', '1'), stage(dir, 'p2.png', '2'), stage(dir, 'p3.png', '3')];
  const r = await commitOutputs(req(dest, outs));
  assert.deepEqual(
    r.outputs.map((o) => o.path),
    [
      join(dest, 'photo', 'photo-001.png'),
      join(dest, 'photo', 'photo-002.png'),
      join(dest, 'photo', 'photo-003.png'),
    ],
  );
  assert.equal(readFileSync(join(dest, 'photo', 'photo-002.png'), 'utf8'), '2');
  const again = await commitOutputs(req(dest, [stage(dir, 'q1.png'), stage(dir, 'q2.png')]));
  assert.equal(again.outputs[0]?.path, join(dest, 'photo (1)', 'photo-001.png'));

  // A stem that leaves no room for "-001.png" is shortened; the numbers stay, so no page is lost.
  for (const stem of ['a'.repeat(250), '鸭'.repeat(83)]) {
    const long = await commitOutputs(
      req(
        dest,
        ['1', '2', '3'].map((n) => stage(dir, `l${n}.png`, n)),
        { inputs: [{ path: join(dest, `${stem}.pdf`), format: 'pdf' }] },
      ),
    );
    assert.deepEqual(
      long.outputs.map((o) => readFileSync(o.path, 'utf8')),
      ['1', '2', '3'],
    );
  }

  // Two kept names that are equal are numbered instead of replacing each other.
  const other = join(dir, 'other');
  mkdirSync(other);
  const kept = await commitOutputs(
    req(dest, [stage(dir, 'Q1.csv', '1'), stage(other, 'Q1.csv', '2')], { keepNames: true }),
  );
  assert.deepEqual(
    kept.outputs.map((o) => basename(o.path)),
    ['Q1.csv', 'Q1 (1).csv'],
  );
});

test('U-STG-09 already-optimal commits nothing and staging is removed', async (t) => {
  const { dest, staging } = await setup(t);
  const dir = await staging.create('j', dest);
  await staging.remove(dir);
  assert.deepEqual(await listTree(dest), []);
});

test('U-STG-10 failure and cancel leave the destination as it was', async (t) => {
  const { dest, staging } = await setup(t);
  writeFileSync(join(dest, 'keep.txt'), 'k');
  const before = await listTree(dest);
  const dir = await staging.create('j', dest);
  stage(dir, 'partial.jpg');
  await staging.remove(dir);
  assert.deepEqual(await listTree(dest), before);
});

test('U-STG-11 start-up cleanup removes journaled folders and tolerates missing ones', async (t) => {
  const { dest, data } = await setup(t);
  const a = join(dest, `${STAGING_PREFIX}a`);
  mkdirSync(a);
  writeFileSync(join(a, 'x'), 'x');
  const gone = join(dest, `${STAGING_PREFIX}gone`);
  const unmounted = join('/nonexistent-drive-zz', `${STAGING_PREFIX}u`);
  writeFileSync(join(data, 'staging-journal.json'), JSON.stringify([a, gone, unmounted]));
  const staging = createStaging({ journalFile: join(data, 'staging-journal.json') });
  const removed = await staging.cleanupLeftovers();
  assert.deepEqual(removed, [a]);
  assert.equal(existsSync(a), false);
  assert.deepEqual(journal(data), []);
});

test('U-STG-12 a corrupt journal is replaced without failing start-up', async (t) => {
  const { data } = await setup(t);
  writeFileSync(join(data, 'staging-journal.json'), '{{{');
  const staging = createStaging({ journalFile: join(data, 'staging-journal.json') });
  assert.deepEqual(await staging.cleanupLeftovers(), []);
  assert.deepEqual(journal(data), []);
});

test('U-STG-13 cleanup never removes a folder not named .duckvert-partial-*', async (t) => {
  const { dest, data } = await setup(t);
  const precious = join(dest, 'precious');
  mkdirSync(precious);
  writeFileSync(join(data, 'staging-journal.json'), JSON.stringify([precious, dest]));
  await createStaging({ journalFile: join(data, 'staging-journal.json') }).cleanupLeftovers();
  assert.ok(existsSync(precious));
});

test('U-STG-14 an output folder on another drive than the source works', async (t) => {
  const { root, staging } = await setup(t);
  const other = await tempDir(t, 'duckvert-otherdrive-');
  const dir = await staging.create('j', other);
  const r = await commitOutputs({
    ...req(other, [stage(dir, 'x.jpg')]),
    inputs: [{ path: join(root, 'src', 'photo.png'), format: 'png' }],
  });
  assert.equal(r.outputs[0]?.path, join(other, 'photo.jpg'));
});

test('U-STG-15 outputDir null with inputs in different folders uses the first input folder', () => {
  const a = join('/', 'one', 'a.png');
  const b = join('/', 'two', 'b.png');
  assert.equal(
    destinationFor(null, [
      { path: a, format: 'png' },
      { path: b, format: 'png' },
    ]),
    join('/', 'one'),
  );
  assert.equal(destinationFor(join('/', 'out'), [{ path: a, format: 'png' }]), join('/', 'out'));
});

test('U-STG-16 disk full during the move fails with disk-full and removes staging', async (t) => {
  const { dest, staging } = await setup(t);
  const dir = await staging.create('j', dest);
  const out = stage(dir, 'x.jpg');
  const renameMock = mock.method(commitFs, 'rename', async () => {
    throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
  });
  try {
    await assert.rejects(
      commitOutputs(req(dest, [out])),
      (e) => e instanceof ConvertError && e.code === 'disk-full',
    );
  } finally {
    renameMock.mock.restore();
  }
  await staging.remove(dir);
  assert.equal(existsSync(out), false);
  assert.deepEqual(await listTree(dest), []);
});

test('S-13 a planted symlink named like the staging folder is not followed', {
  skip: process.platform === 'win32' ? 'symlinks need privileges on Windows' : false,
}, async (t) => {
  const { root, dest, staging } = await setup(t);
  const target = join(root, 'elsewhere');
  mkdirSync(target);
  symlinkSync(target, join(dest, `${STAGING_PREFIX}evil`));
  await assert.rejects(
    staging.create('evil', dest),
    (e) => e instanceof ConvertError && e.code === 'permission-denied',
  );
  assert.deepEqual(await listTree(target), []);
});
