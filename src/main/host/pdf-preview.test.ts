import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { type FakeWorker, fakeWorkers, settle } from '../../../tests/helpers/fake-worker.ts';
import { createPdfPreviews, PREVIEW_IDLE_MS, PREVIEW_TIMEOUT_MS } from './pdf-preview.ts';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff]);

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

function setup() {
  const { fork, workers } = fakeWorkers('hang');
  const previews = createPdfPreviews({ fork: () => fork('preview') });
  const asked = (w: FakeWorker | undefined) =>
    (w?.received ?? []) as { id: number; path: string; page: number }[];
  const answer = (w: FakeWorker | undefined, extra: Record<string, unknown>) =>
    w?.send({ type: 'preview-result', id: asked(w).at(-1)?.id, ...extra });
  return { previews, workers, asked, answer };
}

test('U-PVW-01 previews run one at a time in one worker and come back as a data URL', async () => {
  const s = setup();
  const a = s.previews.get('/a.pdf', 1);
  const b = s.previews.get('/a.pdf', 2);
  await settle();
  const [w] = s.workers;
  assert.deepEqual(
    s.asked(w).map((m) => [m.path, m.page]),
    [['/a.pdf', 1]],
  );
  s.answer(w, { ok: true, pages: 3, image: JPEG });
  assert.deepEqual(await a, { pages: 3, image: 'data:image/jpeg;base64,/9j/' });
  await settle();
  assert.equal(s.asked(w).at(-1)?.page, 2);
  s.answer(w, { ok: false });
  assert.equal(await b, null);
  assert.equal(s.workers.length, 1);
  mock.timers.tick(PREVIEW_IDLE_MS);
  assert.equal(w?.killed, true);
});

test('U-PVW-02 a file that hangs or crashes the worker has no preview; the next one gets a new worker', async () => {
  const s = setup();
  const hangs = s.previews.get('/hangs.pdf', 1);
  const crashes = s.previews.get('/crashes.pdf', 1);
  const fine = s.previews.get('/fine.pdf', 1);
  await settle();
  mock.timers.tick(PREVIEW_TIMEOUT_MS);
  assert.equal(await hangs, null);
  assert.equal(s.workers[0]?.killed, true);
  await settle();
  s.workers[1]?.exit(139);
  assert.equal(await crashes, null);
  await settle();
  s.answer(s.workers[2], { ok: true, pages: 1, image: JPEG });
  assert.equal((await fine)?.pages, 1);
});

test('U-PVW-03 a malformed answer gives no preview; after shutdown nothing starts', async () => {
  const s = setup();
  for (const bad of [
    { ok: true },
    { ok: true, pages: 0, image: JPEG },
    { ok: true, pages: 1, image: 'data:text/html,x' },
    { ok: true, pages: 1, image: new Uint8Array(2 * 1024 * 1024) },
  ]) {
    const p = s.previews.get('/a.pdf', 1);
    await settle();
    s.workers[0]?.send({ type: 'preview-result', id: -1, ok: true, pages: 9, image: JPEG });
    s.answer(s.workers[0], bad);
    assert.equal(await p, null);
  }
  const pending = s.previews.get('/b.pdf', 1);
  await settle();
  s.previews.shutdown();
  assert.equal(await pending, null);
  assert.equal(await s.previews.get('/c.pdf', 1), null);
  assert.equal(s.workers.length, 1);
});
