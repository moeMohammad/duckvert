import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESCRIPTORS } from '../../../converters/descriptors.ts';
import { expandRoute } from '../../../converters/types.ts';
import type { FileInfo } from '../../../shared/files.ts';
import { ERROR_CODES, type Job, type JobEvent, WARNING_CODES } from '../../../shared/jobs.ts';
import { isVisible, visibleValues } from '../../../shared/options.ts';
import { routeKey } from '../../../shared/settings.ts';
import { validateRequest } from '../../../shared/validate.ts';
import { createFilesStore } from '../stores/files.ts';
import { applyJobEvents, createJobsStore } from '../stores/jobs.ts';
import { formatBytes, parseSize, savedPercent, sizeText } from './format.ts';
import * as mergePages from './merge-pages.ts';
import { ERROR_MESSAGES, failureText, WARNING_MESSAGES } from './messages.ts';
import { commonTargets, fieldsFor, initialOptions, targetsFor } from './routes.ts';
import { createStore } from './store.ts';
import { visibleRange } from './virtual.ts';

const job = (id: string, extra: Partial<Job> = {}): Job => ({
  id,
  spec: {
    op: 'convert',
    inputs: [{ path: `/a/${id}.png`, format: 'png' }],
    to: 'jpg',
    options: {},
    outputDir: null,
  },
  converterId: 'image',
  lane: 'light',
  status: 'queued',
  progress: null,
  inputBytes: 10,
  outputs: [],
  warnings: [],
  ...extra,
});

test('U-RND-01 store: subscribe, update, unsubscribe; an unchanged value does not notify', () => {
  const s = createStore({ a: 1, b: 1 });
  let all = 0;
  const off = s.subscribe(() => all++);
  s.set((x) => ({ ...x, b: 2 }));
  s.set((x) => ({ ...x, a: 5 }));
  s.set((x) => x);
  assert.equal(all, 2);
  off();
  s.set((x) => ({ ...x, a: 9 }));
  assert.equal(all, 2);
});

test('U-RND-02 jobs store: events in any valid order match the list snapshot', () => {
  const events: JobEvent[] = [
    { type: 'added', job: job('1') },
    { type: 'added', job: job('2') },
    { type: 'updated', id: '1', patch: { status: 'running', progress: 0.2 } },
    { type: 'updated', id: '2', patch: { status: 'running' } },
    { type: 'updated', id: '1', patch: { status: 'done', progress: 1 } },
    { type: 'removed', id: '2' },
  ];
  const store = createJobsStore(() => {});
  for (const e of events) store.apply(e);
  store.flush();
  const snapshot = [{ ...job('1'), status: 'done' as const, progress: 1 }];
  assert.deepEqual([...store.get().values()], snapshot);
  const loaded = createJobsStore();
  loaded.load(snapshot);
  assert.deepEqual([...loaded.get().values()], [...store.get().values()]);
});

test('U-RND-16 jobs store applies a burst of events as one batch: one copy, one notification', () => {
  const flushes: (() => void)[] = [];
  const store = createJobsStore((f) => flushes.push(f));
  let notified = 0;
  store.subscribe(() => notified++);
  for (let i = 0; i < 1000; i++) store.apply({ type: 'added', job: job(String(i)) });
  for (let i = 0; i < 1000; i++)
    store.apply({ type: 'updated', id: String(i), patch: { status: 'running' } });
  assert.equal(flushes.length, 1, 'one flush scheduled for the burst');
  assert.equal(store.get().size, 0, 'nothing applied before the flush');
  flushes[0]?.();
  assert.equal(notified, 1);
  assert.equal(store.get().size, 1000);
  assert.equal(store.get().get('999')?.status, 'running');
  // A later event schedules a new batch.
  store.apply({ type: 'removed', id: '0' });
  assert.equal(flushes.length, 2);
  // A batch that changes nothing keeps the same state object.
  const state = store.get();
  assert.equal(applyJobEvents(state, [{ type: 'removed', id: 'missing' }]), state);
});

test('U-RND-03 jobs store ignores updated for an unknown id', () => {
  const state = new Map([['1', job('1')]]);
  assert.equal(
    applyJobEvents(state, [{ type: 'updated', id: 'x', patch: { status: 'done' } }]),
    state,
  );
});

test('U-RND-04 targets for each readable format equal the routes in the descriptors', () => {
  const expected = new Map<string, Set<string>>();
  for (const d of DESCRIPTORS) {
    for (const r of d.routes) {
      if (r.arity === 'many-to-one') continue;
      for (const e of expandRoute(r)) {
        if (e.op !== 'convert') continue;
        if (!expected.has(e.from)) expected.set(e.from, new Set());
        expected.get(e.from)?.add(e.to);
      }
    }
  }
  for (const [from, tos] of expected)
    assert.deepEqual(new Set(targetsFor('convert', from)), tos, from);
  // Written out, so a target lost from the descriptors fails here.
  assert.equal(targetsFor('convert', 'png').sort().join(), 'avif,bmp,gif,ico,jpg,pdf,tiff,webp');
});

test('U-RND-05 Convert all to offers targets valid for every file; empty for mixed categories', () => {
  const both = commonTargets('convert', ['png', 'svg']);
  assert.ok(both.includes('jpg'));
  assert.ok(!both.includes('png') || targetsFor('convert', 'png').includes('png'));
  assert.deepEqual(commonTargets('convert', ['png', 'mp4']), []);
  assert.deepEqual(commonTargets('convert', []), []);
});

test('U-RND-06 files store: one row per path; unsupported kept apart with their reason', () => {
  const files = createFilesStore();
  const ok = { path: '/a.png', name: 'a.png', bytes: 1, format: 'png', category: 'image' as const };
  const bad = {
    path: '/b.xyz',
    name: 'b.xyz',
    bytes: 1,
    format: null,
    category: null,
    reason: 'not supported',
  };
  files.add([ok, bad]);
  files.add([ok, bad]);
  assert.equal(files.get().rows.length, 1);
  assert.deepEqual(files.get().unsupported, [bad]);
});

test('U-RND-07 option visibility follows showIf; hidden fields are not sent', () => {
  const fields = fieldsFor('convert', ['png'], 'webp');
  const values = initialOptions(fields, undefined);
  const quality = fields.find((f) => f.key === 'quality');
  assert.ok(quality && isVisible(quality, values));
  const lossless = { ...values, lossless: true };
  assert.equal(quality && isVisible(quality, lossless), false);
  assert.equal('quality' in visibleValues(fields, lossless), false);
  assert.equal('maxWidth' in visibleValues(fields, values), false);
});

test('U-RND-08 size input parses and formats sizes', () => {
  assert.equal(parseSize('25'), 25 * 1024 ** 2);
  assert.equal(parseSize('25 MB'), 25 * 1024 ** 2);
  assert.equal(parseSize('1.5GB'), 1.5 * 1024 ** 3);
  assert.equal(parseSize('800kb'), 800 * 1024);
  assert.equal(parseSize('2,5 mb'), 2.5 * 1024 ** 2);
  for (const bad of ['abc', '0', '-5', '0 MB', '', '5 parsecs'])
    assert.equal(parseSize(bad), null, bad);
  assert.equal(sizeText(25 * 1024 ** 2), '25 MB');
  assert.equal(sizeText(800 * 1024), '800 KB');
  assert.equal(parseSize(sizeText(1.5 * 1024 ** 3)), 1.5 * 1024 ** 3);
});

test('U-RND-09 formatting helpers', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 ** 2), '5.0 MB');
  assert.equal(savedPercent(100, 25), 75);
  assert.equal(savedPercent(100, 150), 0);
  assert.equal(savedPercent(0, 10), 0);
  assert.equal(savedPercent(100, -1), 0);
});

test('U-RND-10 every error and warning code has a plain message', () => {
  for (const code of ERROR_CODES) {
    const m = ERROR_MESSAGES[code];
    assert.ok(m && m.length > 5, code);
    assert.ok(!m.includes(code) || code === 'cancelled', `${code} message contains the code`);
    assert.ok(!/at \w+ \(|Error:|stack/i.test(m));
  }
  for (const code of WARNING_CODES) {
    const m = WARNING_MESSAGES[code];
    assert.ok(m && m.length > 5 && !m.includes(code), code);
  }
});

test('U-RND-17 a failure shows its message once, with the reason only when it adds something', () => {
  const plain = ERROR_MESSAGES['encrypted-pdf'];
  assert.equal(failureText({ code: 'encrypted-pdf', message: plain }), plain);
  assert.equal(
    failureText({ code: 'shape-mismatch', message: 'Page 9 does not exist.' }),
    `${ERROR_MESSAGES['shape-mismatch']} Page 9 does not exist.`,
  );
  assert.equal(failureText(undefined), ERROR_MESSAGES.internal);
  for (const file of ['/home/a/gre.pdf', 'C:\\Users\\a\\gre.pdf'])
    assert.equal(
      failureText({ code: 'encrypted-pdf', message: plain, file, log: [] }),
      `gre.pdf: ${plain}`,
    );
});

test('U-RND-14 virtual list visible range', () => {
  assert.deepEqual(visibleRange(0, 640, 64, 1000, 5), { start: 0, end: 16 });
  assert.deepEqual(visibleRange(6400, 640, 64, 1000, 5), { start: 95, end: 116 });
  assert.deepEqual(visibleRange(64_000, 640, 64, 1000, 5), { start: 994, end: 1000 });
  assert.deepEqual(visibleRange(0, 640, 64, 0), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(0, 640, 64, 3), { start: 0, end: 3 });
});

test('U-RND-15 last-used options apply to the same route only', () => {
  const fields = fieldsFor('convert', ['png'], 'jpg');
  const last = { [routeKey('convert', 'png', 'jpg')]: { quality: 33, nonsense: 5 } };
  assert.equal(initialOptions(fields, last[routeKey('convert', 'png', 'jpg')]).quality, 33);
  assert.equal(initialOptions(fields, last[routeKey('convert', 'png', 'webp')]).quality, 82);
  const webp = fieldsFor('convert', ['png'], 'webp');
  assert.equal(initialOptions(webp, { quality: 500 }).quality, 100);
});

test('U-RND-11 page-range text parses; zero, reversed, letters and pages past the end are rejected', async () => {
  const { parseRanges, resolveRanges } = await import('../../../shared/pages.ts');
  const r = parseRanges('1-3, 7, 10-');
  assert.ok(r.ok);
  if (r.ok)
    assert.deepEqual(r.ranges, [
      { start: 1, end: 3 },
      { start: 7, end: 7 },
      { start: 10, end: null },
    ]);
  for (const bad of ['0', '5-2', 'a-b', '', '1,,2', '-3']) {
    const x = parseRanges(bad);
    assert.equal(x.ok, false, bad);
    if (!x.ok) assert.ok(x.error.length > 5);
  }
  const past = resolveRanges([{ start: 9, end: 12 }], 10);
  assert.equal(past.ok, false);
  if (!past.ok) assert.match(past.error, /12.*10 pages/);
});

test('U-RND-12 split modes give the expected page groups for a 10-page document', async () => {
  const { splitGroups } = await import('../../../shared/pages.ts');
  const g = (mode: 'ranges' | 'every' | 'single', o = {}) => {
    const r = splitGroups(mode, 10, o);
    return r.ok ? r.groups : r.error;
  };
  assert.deepEqual(g('single'), [[1], [2], [3], [4], [5], [6], [7], [8], [9], [10]]);
  assert.deepEqual(g('every', { every: 4 }), [
    [1, 2, 3, 4],
    [5, 6, 7, 8],
    [9, 10],
  ]);
  assert.deepEqual(g('ranges', { ranges: '1-2, 9-' }), [
    [1, 2],
    [9, 10],
  ]);
  assert.deepEqual(g('ranges', { ranges: '2-4, 3-5' }), [
    [2, 3, 4],
    [3, 4, 5],
  ]);
  assert.equal(typeof g('every', { every: 0 }), 'string');
});

test('U-RND-13 reorder: up, down, to an index; out-of-range indices change nothing', async () => {
  const { moveItem } = await import('./reorder.ts');
  const l = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveItem(l, 2, 'up'), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveItem(l, 1, 'down'), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveItem(l, 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveItem(l, 0, 3), ['b', 'c', 'd', 'a']);
  assert.deepEqual(moveItem(l, 0, 'up'), l);
  assert.deepEqual(moveItem(l, 3, 'down'), l);
  assert.deepEqual(moveItem(l, 9, 'up'), l);
  assert.deepEqual(moveItem(l, -1, 0), l);
  assert.deepEqual(moveItem(l, 1, 3), ['a', 'c', 'd', 'b']);
});

test('U-RND-18 PDF previews: each page is asked for once, failures are retried, the oldest are dropped', async () => {
  const { createPreviewCache, MAX_PREVIEWS } = await import('./pdf-previews.ts');
  const asked: string[] = [];
  const get = createPreviewCache(async ({ path, page }) => {
    asked.push(`${path}#${page}`);
    if (path === '/throws.pdf') throw new Error('refused');
    return path === '/bad.pdf' ? null : { pages: 1, image: 'data:image/jpeg;base64,' };
  });
  const file = (path: string, bytes = 1) => ({ path, bytes });
  const [first, same] = await Promise.all([get(file('/a.pdf'), 1), get(file('/a.pdf'), 1)]);
  assert.equal(first, same);
  await get(file('/a.pdf'), 2);
  assert.deepEqual(asked, ['/a.pdf#1', '/a.pdf#2']);
  await get(file('/a.pdf', 2), 1);
  assert.equal(asked.length, 3, 'a file whose size changed is asked for again');
  for (const path of ['/bad.pdf', '/throws.pdf']) {
    assert.equal(await get(file(path), 1), null);
    assert.equal(await get(file(path), 1), null);
    assert.equal(asked.filter((p) => p === `${path}#1`).length, 2);
  }
  for (let i = 1; i <= MAX_PREVIEWS; i++) await get(file('/long.pdf'), i);
  const before = asked.length;
  await get(file('/long.pdf'), MAX_PREVIEWS);
  assert.equal(asked.length, before);
  await get(file('/a.pdf'), 1);
  assert.equal(asked.length, before + 1);
});

/** a.pdf has 3 pages, b.pdf 2, and the page count of locked.pdf is never known. */
function mergeList() {
  const pdf = (name: string): FileInfo => ({
    path: `/${name}`,
    name,
    bytes: 1,
    format: 'pdf',
    category: 'pdf',
  });
  let m = mergePages.addFiles(mergePages.EMPTY_MERGE, [pdf('a.pdf'), pdf('b.pdf')]);
  m = mergePages.addFiles(m, [pdf('b.pdf'), pdf('locked.pdf')]);
  // Page counts arrive in any order.
  m = mergePages.setPageCount(m, '/b.pdf', 2);
  return mergePages.setPageCount(m, '/a.pdf', 3);
}
const pageList = (m: mergePages.MergeList) =>
  m.pages.map((p) => `${p.path[1]}${p.page ?? ''}`).join(' ');
const fileList = (m: mergePages.MergeList) => m.files.map((f) => f.name[0]).join('');

test('U-RND-19 merge pages: a file stands for itself until its page count is known, then its pages take its place', () => {
  const m = mergeList();
  assert.equal(pageList(m), 'a1 a2 a3 b1 b2 l');
  assert.equal(mergePages.isChanged(m), false);
  // A count that arrives twice, or for a file that is gone, changes nothing.
  assert.equal(mergePages.setPageCount(m, '/a.pdf', 9), m);
  const gone = mergePages.removeFile(m, '/locked.pdf');
  assert.equal(mergePages.setPageCount(gone, '/locked.pdf', 4), gone);
  assert.equal(pageList(gone), 'a1 a2 a3 b1 b2');
});

test('U-RND-20 merge pages: a page goes anywhere, a file moves as a block, removing and resetting', () => {
  const m = mergeList();
  const mixed = mergePages.movePage(mergePages.movePage(m, 3, 0), 3, 5);
  assert.equal(pageList(mixed), 'b1 a1 a2 b2 l a3');
  assert.equal(fileList(mixed), 'bal', 'files are listed by their first page');
  assert.equal(mergePages.isChanged(mixed), true);
  // Down: behind the last page of the next file. Up: in front of the first page of the previous.
  assert.equal(pageList(mergePages.moveFile(mixed, 0, 1)), 'a1 a2 l a3 b1 b2');
  assert.equal(pageList(mergePages.moveFile(mixed, 2, 1)), 'b1 l a1 a2 b2 a3');
  assert.equal(pageList(mergePages.moveFile(m, 2, 0)), 'l a1 a2 a3 b1 b2');
  assert.equal(pageList(mergePages.moveFile(m, 0, -1)), pageList(m));

  let fewer = mergePages.removePage(mergePages.removePage(mixed, 0), 2);
  assert.equal(pageList(fewer), 'a1 a2 l a3');
  assert.equal(fileList(fewer), 'alb', 'a file without pages stays listed, last');
  assert.deepEqual(
    [...mergePages.pagesUsed(fewer)],
    [
      ['/a.pdf', 3],
      ['/locked.pdf', 1],
    ],
  );
  assert.equal(pageList(mergePages.moveFile(fewer, 2, 0)), pageList(fewer));
  assert.equal(pageList(mergePages.moveFile(fewer, 0, 2)), pageList(fewer));
  fewer = mergePages.resetPages(fewer);
  assert.equal(pageList(fewer), 'a1 a2 a3 l b1 b2');
  assert.equal(mergePages.isChanged(fewer), false);
});

test('U-RND-21 merge pages become job inputs: one per run of pages, without a page list for whole files, which is also how they go when pages are not arranged', () => {
  const inputs = (m: mergePages.MergeList) =>
    mergePages.mergeInputs(m).map((i) => `${i.path} ${i.pages ?? 'all'}`);
  const m = mergeList();
  const whole = mergePages.wholeFiles(mergePages.removePage(mergePages.movePage(m, 3, 0), 2));
  assert.deepEqual(whole, [
    { path: '/b.pdf', format: 'pdf' },
    { path: '/a.pdf', format: 'pdf' },
    { path: '/locked.pdf', format: 'pdf' },
  ]);
  assert.deepEqual(inputs(m), ['/a.pdf all', '/b.pdf all', '/locked.pdf all']);
  assert.deepEqual(inputs(mergePages.movePage(m, 3, 2)), [
    '/a.pdf 1-2',
    '/b.pdf 1',
    '/a.pdf 3',
    '/b.pdf 2',
    '/locked.pdf all',
  ]);
  assert.deepEqual(inputs(mergePages.movePage(m, 2, 0)).slice(0, 1), ['/a.pdf 3,1-2']);
  assert.deepEqual(inputs(mergePages.removePage(m, 1)).slice(0, 1), ['/a.pdf 1,3']);
  // What main will accept.
  for (const list of [m, mergePages.movePage(m, 2, 0)]) {
    const spec = { op: 'merge', to: 'pdf', options: {}, outputDir: null };
    const r = validateRequest('jobs:enqueue', {
      specs: [{ ...spec, inputs: mergePages.mergeInputs(list) }],
    });
    assert.ok(r.ok);
  }
});
