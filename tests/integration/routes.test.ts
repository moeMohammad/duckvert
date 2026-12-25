// I-ALL: generated coverage of every route in the descriptors.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { DESCRIPTORS } from '../../src/converters/descriptors.ts';
import { expandRoute } from '../../src/converters/types.ts';
import { detectFromBytes, readHead } from '../../src/main/inspect.ts';
import { getFormat } from '../../src/shared/formats.ts';
import type { Job, JobSpec, Op } from '../../src/shared/jobs.ts';
import { fixture } from '../helpers/fixtures.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { listTree } from '../helpers/list-tree.ts';
import { probeImage, probeMedia } from '../helpers/probes.ts';
import { runJob } from '../helpers/run-job.ts';
import { SHARP_CONVERTERS, SHARP_ONLY } from '../helpers/sharp-converters.ts';
import { tempDir } from '../helpers/temp.ts';
import { EXPECTED_CODECS, fixtureFor } from './fixture-map.ts';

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

/** Pictures keep their size; video and sound keep their length and get a codec that fits. */
async function checkContent(route: RouteCase, src: string, out: string): Promise<void> {
  // An ICO holds several sizes (U-ICO-03), SVG has a density option (I-IMG-15), and sharp
  // cannot read the HEIC source (I-IMG-16).
  if (
    route.converterId === 'image' &&
    route.to !== 'ico' &&
    !['svg', 'heic'].includes(route.from)
  ) {
    const [a, b] = [await probeImage(src), await probeImage(out)];
    assert.deepEqual([b.width, b.height], [a.width, a.height], 'I-ALL-01: the size changed');
  }
  if (route.converterId === 'video' || route.converterId === 'audio') {
    const [a, b] = [probeMedia(src), probeMedia(out)];
    assert.ok(
      Math.abs(b.duration - a.duration) <= 0.2,
      `I-ALL-01: ${b.duration} s, ${a.duration} s`,
    );
    const type = getFormat(route.to)?.category;
    const codec = b.streams.find((s) => s.type === type && !s.disposition.attached_pic)?.codec;
    assert.ok(codec, `I-ALL-01: no ${type} stream`);
    const allowed = EXPECTED_CODECS[route.to];
    if (allowed) assert.ok(allowed.includes(codec), `I-ALL-01: ${codec}`);
  }
}

for (const route of ROUTES) {
  const label = `${route.converterId} ${route.op} ${route.from} → ${route.to}`;
  const fx = fixtureFor(route.op, route.from);
  const name = fx.name;
  const needsLo =
    route.converterId === 'office' || (route.converterId === 'markup' && route.to === 'docx');
  const skip = needsLo && !testSoffice() ? NO_LIBREOFFICE : fx.skip;

  // One conversion answers I-ALL-01, -02 and -03, and a second run answers I-ALL-04: a test per
  // ID ran the same conversion five times for every route, most of the suite's CPU time.
  test(`I-ALL-01/02/03/04 ${label}: right format, source unchanged, nothing left behind, a second run gives a (1) copy`, {
    skip,
  }, async (t) => {
    assert.ok(name, `no fixture for ${route.from}`);
    const { dir, src } = await prepare(t, route);
    const before = { bytes: readFileSync(src), mtime: statSync(src).mtimeMs };
    const sourceUnchanged = () => {
      assert.deepEqual(readFileSync(src), before.bytes, 'I-ALL-02: the source changed');
      assert.equal(statSync(src).mtimeMs, before.mtime, 'I-ALL-02: the source was touched');
    };
    const onlyOutputs = async (jobs: Job[]) => {
      const outputs = jobs.flatMap((j) =>
        j.outputs.map((o) =>
          o.path
            .slice(dir.length + 1)
            .split('\\')
            .join('/'),
        ),
      );
      const tree = (await listTree(dir)).filter(
        (p) => !p.endsWith('/') && !p.startsWith('journal-'),
      );
      assert.deepEqual(tree.sort(), [basename(src), ...outputs].sort(), 'I-ALL-03: extra files');
    };

    const job = await runJob(specFor(route, src), dir);
    assert.equal(job.status, 'done', `I-ALL-01: ${JSON.stringify(job.error)}`);
    assert.ok(job.outputs.length > 0, 'I-ALL-01: no outputs');
    for (const out of job.outputs) {
      assert.ok(out.bytes > 0);
      assert.equal(await detected(out.path), route.to, `I-ALL-01: ${out.path}`);
      await checkContent(route, src, out.path);
    }
    sourceUnchanged();
    await onlyOutputs([job]);

    // Routes that make a folder of files have no "(1)" rule per file.
    if (route.arity !== 'one-to-one') return;
    const again = await runJob(specFor(route, src), dir);
    assert.equal(again.status, 'done', `I-ALL-04: ${JSON.stringify(again.error)}`);
    assert.match(basename(again.outputs[0]?.path ?? ''), / \(1\)\./, 'I-ALL-04');
    sourceUnchanged();
    await onlyOutputs([job, again]);
  });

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
