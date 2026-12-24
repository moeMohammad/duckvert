// I-ALL: generated coverage of every route in the descriptors.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { DESCRIPTORS } from '../../src/converters/descriptors.ts';
import { expandRoute } from '../../src/converters/types.ts';
import { detectFromBytes, readHead } from '../../src/main/inspect.ts';
import { getFormat } from '../../src/shared/formats.ts';
import type { JobSpec, Op } from '../../src/shared/jobs.ts';
import { fixture } from '../helpers/fixtures.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { listTree } from '../helpers/list-tree.ts';
import { runJob } from '../helpers/run-job.ts';
import { SHARP_CONVERTERS, SHARP_ONLY } from '../helpers/sharp-converters.ts';
import { tempDir } from '../helpers/temp.ts';
import { fixtureFor } from './fixture-map.ts';

const NAME_VARIANTS_DIR = 'names';

interface RouteCase {
  op: Op;
  from: string;
  to: string;
  converterId: string;
  arity: string;
}

const ROUTES: RouteCase[] = DESCRIPTORS.filter(
  (d) => !SHARP_ONLY || SHARP_CONVERTERS.includes(d.id),
).flatMap((d) =>
  d.routes
    .filter((r) => r.arity === 'one-to-one' || r.arity === 'one-to-many')
    .flatMap((r) => expandRoute(r).map((e) => ({ ...e, converterId: d.id, arity: r.arity }))),
);

async function prepare(t: Parameters<typeof tempDir>[0], route: RouteCase, name?: string) {
  const dir = await tempDir(t);
  const f = fixtureFor(route.op, route.from);
  const src = join(dir, name ?? `input.${getFormat(route.from)?.extensions[0] ?? route.from}`);
  if (!f.name) throw new Error(`No fixture for ${route.op} ${route.from}`);
  copyFileSync(fixture(f.name), src);
  return { dir, src };
}

function specFor(route: RouteCase, src: string): JobSpec {
  return {
    op: route.op,
    inputs: [{ path: src, format: route.from }],
    to: route.to,
    options: {},
    outputDir: null,
  };
}

async function detected(path: string): Promise<string | null> {
  return detectFromBytes(await readHead(path), basename(path)).format;
}

for (const route of ROUTES) {
  const label = `${route.converterId} ${route.op} ${route.from} → ${route.to}`;
  const fx = fixtureFor(route.op, route.from);
  const name = fx.name;
  const needsLo =
    route.converterId === 'office' || (route.converterId === 'markup' && route.to === 'docx');
  const skip = needsLo && !testSoffice() ? NO_LIBREOFFICE : fx.skip;

  test(`I-ALL-01 ${label}: converts with defaults and the output is the target format`, {
    skip,
  }, async (t) => {
    assert.ok(name, `no fixture for ${route.from}`);
    const { dir, src } = await prepare(t, route);
    const job = await runJob(specFor(route, src), dir);
    assert.equal(job.status, 'done', JSON.stringify(job.error));
    assert.ok(job.outputs.length > 0, 'no outputs');
    for (const out of job.outputs) {
      assert.ok(out.bytes > 0);
      assert.equal(await detected(out.path), route.to, out.path);
    }
  });

  test(`I-ALL-02 ${label}: the source is unchanged`, { skip }, async (t) => {
    const { dir, src } = await prepare(t, route);
    const before = { bytes: readFileSync(src), mtime: statSync(src).mtimeMs };
    await runJob(specFor(route, src), dir);
    assert.deepEqual(readFileSync(src), before.bytes);
    assert.equal(statSync(src).mtimeMs, before.mtime);
  });

  test(`I-ALL-03 ${label}: nothing else is left in the destination`, { skip }, async (t) => {
    const { dir, src } = await prepare(t, route);
    const job = await runJob(specFor(route, src), dir);
    const expected = [
      basename(src),
      ...job.outputs.map((o) =>
        o.path
          .slice(dir.length + 1)
          .split('\\')
          .join('/'),
      ),
    ];
    const folders = job.outputs.length > 1 ? [`${basename(job.outputs[0]?.path ?? '', '')}`] : [];
    const tree = (await listTree(dir)).filter((p) => !p.endsWith('/') && !p.startsWith('journal-'));
    assert.deepEqual(tree.sort(), expected.sort(), JSON.stringify(folders));
  });

  if (route.arity === 'one-to-one') {
    test(`I-ALL-04 ${label}: running twice gives a (1) copy`, { skip }, async (t) => {
      const { dir, src } = await prepare(t, route);
      const a = await runJob(specFor(route, src), dir);
      const b = await runJob(specFor(route, src), dir);
      assert.equal(a.status, 'done');
      assert.equal(b.status, 'done');
      assert.match(basename(b.outputs[0]?.path ?? ''), / \(1\)\./);
    });
  }

  if (route.from === 'png' && route.op === 'convert') {
    test(`I-ALL-05 ${label}: every name variant converts`, async (t) => {
      const { readdirSync } = await import('node:fs');
      const variants = readdirSync(fixture(NAME_VARIANTS_DIR));
      assert.ok(variants.length >= 7);
      for (const v of variants) {
        const dir = await tempDir(t);
        const src = join(dir, v);
        copyFileSync(join(fixture(NAME_VARIANTS_DIR), v), src);
        const job = await runJob(specFor(route, src), dir);
        assert.equal(job.status, 'done', `${JSON.stringify(v)}: ${JSON.stringify(job.error)}`);
      }
    });
  }

  test(`I-ALL-06 ${label}: zero-byte and truncated inputs fail cleanly`, { skip }, async (t) => {
    const { dir, src } = await prepare(t, route);
    const full = readFileSync(src);
    for (const [kind, data] of [
      ['empty', Buffer.alloc(0)],
      ['truncated', full.subarray(0, Math.floor(full.length / 2))],
    ] as const) {
      const sub = join(dir, kind);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(sub);
      const bad = join(sub, basename(src));
      writeFileSync(bad, data);
      const started = Date.now();
      const job = await runJob(specFor(route, bad), dir);
      const ms = Date.now() - started;
      assert.ok(ms < 30_000, `${kind}: ${ms} ms, ${job.status} ${JSON.stringify(job.error)}`);
      // A truncated file that still decodes (formats with redundancy) may succeed; it must
      // never leave anything else behind.
      if (job.status === 'failed') {
        // Half of a text data file can still parse (YAML especially), just into another shape.
        const allowed = ['input-corrupt', 'input-unreadable'];
        if (route.converterId === 'data' && kind === 'truncated') allowed.push('shape-mismatch');
        assert.ok(allowed.includes(job.error?.code ?? ''), `${kind}: ${JSON.stringify(job.error)}`);
        assert.deepEqual(await listTree(sub), [basename(src)]);
      } else {
        assert.equal(kind, 'truncated', `${kind} input was accepted`);
        assert.equal(job.status, 'done');
      }
    }
  });
}
