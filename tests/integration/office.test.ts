// I-OFF: Office documents through LibreOffice. Skipped with a reason when no working LibreOffice
// is available (CI installs one; see TESTING.md section 15).
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { fileUrl } from '../../src/shared/soffice.ts';
import { fixture } from '../helpers/fixtures.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { listTree } from '../helpers/list-tree.ts';
import { probePdf } from '../helpers/probes.ts';
import { killTreeAndWait, processAlive, waitFor } from '../helpers/process.ts';
import { jobHarness, runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];
const soffice = testSoffice();
const skip = soffice ? false : NO_LIBREOFFICE;

async function convert(
  t: Ctx,
  name: string,
  from: string,
  to: string,
  options: Record<string, OptionValue> = {},
) {
  const dir = await tempDir(t);
  const src = join(dir, basename(name));
  copyFileSync(isAbsolute(name) ? name : fixture(name), src);
  const job = await runJob(
    { op: 'convert', inputs: [{ path: src, format: from }], to, options, outputDir: null },
    dir,
  );
  return { job, out: job.outputs[0]?.path ?? '', dir, src };
}

function ok(job: Job) {
  assert.equal(job.status, 'done', JSON.stringify(job.error));
}

const TEXTS: [string, string][] = [
  ['office/text.docx', 'docx'],
  ['office/text.doc', 'doc'],
  ['office/text.odt', 'odt'],
  ['office/text.rtf', 'rtf'],
  ['office/text.txt', 'txt'],
];
const SHEETS: [string, string][] = [
  ['office/sheets.xlsx', 'xlsx'],
  ['office/sheets.xls', 'xls'],
  ['office/sheets.ods', 'ods'],
];
const DECKS: [string, string][] = [
  ['office/slides.pptx', 'pptx'],
  ['slides.ppt', 'ppt'],
  ['office/slides.odp', 'odp'],
];

test('I-OFF-01 every Office format → PDF has pages and the known text', { skip }, async (t) => {
  for (const [list, needle] of [
    [TEXTS, 'Duckvert office fixture'],
    [SHEETS, 'Mallard'],
    [DECKS, 'Duckvert slide 1'],
  ] as const) {
    for (const [name, from] of list) {
      const { job, out } = await convert(t, name, from, 'pdf');
      ok(job);
      const pdf = await probePdf(out);
      assert.ok(pdf.pages >= 1, name);
      assert.ok(pdf.allText().includes(needle), `${name}: ${pdf.allText().slice(0, 80)}`);
    }
  }
});

test('I-OFF-02 each within-family pair converts and the result opens again', {
  skip,
}, async (t) => {
  const families: [[string, string][], string[], string][] = [
    [TEXTS, ['docx', 'odt', 'rtf', 'txt'], 'Duckvert office fixture'],
    [SHEETS, ['xlsx', 'ods'], 'Mallard'],
    [DECKS, ['pptx', 'odp'], 'Duckvert slide'],
  ];
  for (const [sources, targets, needle] of families) {
    for (const [name, from] of sources) {
      for (const to of targets) {
        if (to === from) continue;
        const a = await convert(t, name, from, to);
        ok(a.job);
        const b = await convert(t, a.out, to, 'pdf');
        ok(b.job);
        assert.ok((await probePdf(b.out)).allText().includes(needle), `${from}→${to}`);
      }
    }
  }
});

test('I-OFF-03 a three-slide pptx becomes a three-page PDF', { skip }, async (t) => {
  const { out } = await convert(t, 'office/slides.pptx', 'pptx', 'pdf');
  assert.equal((await probePdf(out)).pages, 3);
});

test('I-OFF-04 xls and ods → csv give the expected values', { skip }, async (t) => {
  for (const [name, from] of [
    ['office/sheets.xls', 'xls'],
    ['office/sheets.ods', 'ods'],
  ] as const) {
    const { job, out } = await convert(t, name, from, 'csv');
    ok(job);
    assert.deepEqual(
      readFileSync(out, 'utf8').trim().split(/\r?\n/),
      ['name,count', 'Mallard,3', 'Teal,7.5'],
      name,
    );
  }
});

test('I-OFF-05 pdf → docx contains the text', { skip }, async (t) => {
  const pdf = await convert(t, 'office/text.odt', 'odt', 'pdf');
  const docx = await convert(t, pdf.out, 'pdf', 'docx');
  ok(docx.job);
  const back = await convert(t, docx.out, 'docx', 'txt');
  assert.match(readFileSync(back.out, 'utf8'), /Duckvert office fixture/);
});

test('I-OFF-06 page range and PDF/A options show in the output', { skip }, async (t) => {
  const one = await convert(t, 'office/slides.pptx', 'pptx', 'pdf', { pageRange: '2' });
  const p = await probePdf(one.out);
  assert.equal(p.pages, 1);
  assert.ok(p.allText().includes('Duckvert slide 2'));
  const two = await convert(t, 'office/slides.odp', 'odp', 'pdf', { pageRange: '1, 3' });
  assert.equal((await probePdf(two.out)).pages, 2);
  const a = await convert(t, 'office/text.docx', 'docx', 'pdf', { pdfa: true });
  assert.match(readFileSync(a.out).toString('latin1'), /pdfaid:part(>|=")2/);
});

test('I-OFF-07 an empty document converts to a one-page PDF', { skip }, async (t) => {
  const { job, out } = await convert(t, 'office/empty.docx', 'docx', 'pdf');
  ok(job);
  assert.equal((await probePdf(out)).pages, 1);
});

test('I-OFF-08 a document with a missing font converts', { skip }, async (t) => {
  const { job, out } = await convert(t, 'office/missing-font.docx', 'docx', 'pdf');
  ok(job);
  assert.match((await probePdf(out)).allText(), /font that is not installed/);
});

function startUserInstance(profile: string): ChildProcess {
  const child = spawn(
    soffice ?? '',
    [
      '--headless',
      '--invisible',
      '--norestore',
      `-env:UserInstallation=${fileUrl(profile, process.platform)}`,
      '--accept=pipe,name=duckvert-user;urp;',
    ],
    {
      stdio: 'ignore',
      detached: process.platform !== 'win32',
    },
  );
  return child;
}

test('I-OFF-09 conversion works while another LibreOffice runs with its own profile', {
  skip,
}, async (t) => {
  const userProfile = await tempDir(t, 'duckvert-user-lo-');
  const other = startUserInstance(userProfile);
  try {
    await waitFor(() => existsSync(join(userProfile, 'user')), 20_000, 100);
    const { job, out } = await convert(t, 'office/text.docx', 'docx', 'pdf');
    ok(job);
    assert.ok((await probePdf(out)).pages >= 1);
  } finally {
    // The whole tree: on Windows soffice.exe is a launcher, and a soffice.bin left running holds
    // this test file open for good (it hung CI for 80 minutes).
    await killTreeAndWait(other);
  }
});

test('I-OFF-10 two queued office jobs both succeed, one after the other', { skip }, async (t) => {
  const dir = await tempDir(t);
  const a = join(dir, 'a.docx');
  const b = join(dir, 'b.odt');
  copyFileSync(fixture('office/text.docx'), a);
  copyFileSync(fixture('office/text.odt'), b);
  const h = jobHarness(dir);
  let max = 0;
  const timer = setInterval(() => {
    max = Math.max(max, h.queue.list().filter((j) => j.status === 'running').length);
  }, 5);
  const { ids } = await h.queue.enqueue([
    {
      op: 'convert',
      inputs: [{ path: a, format: 'docx' }],
      to: 'pdf',
      options: {},
      outputDir: null,
    },
    {
      op: 'convert',
      inputs: [{ path: b, format: 'odt' }],
      to: 'pdf',
      options: {},
      outputDir: null,
    },
  ]);
  const jobs = await h.waitFor(ids);
  clearInterval(timer);
  for (const j of jobs) ok(j);
  assert.equal(max, 1);
});

function sofficeProcessesFor(dir: string): number[] {
  if (process.platform !== 'linux') return [];
  const pids: number[] = [];
  for (const p of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      const cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8');
      if (cmd.includes('soffice') && cmd.includes(dir)) pids.push(Number(p));
    } catch {
      // Gone.
    }
  }
  return pids;
}

test('I-OFF-11 a tiny time limit fails with timeout and leaves no soffice', { skip }, async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'slow.pptx');
  copyFileSync(fixture('office/slides.pptx'), src);
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: src, format: 'pptx' }],
      to: 'pdf',
      options: {},
      outputDir: null,
    },
    dir,
    {
      engines: { officeTimeoutMs: 50 },
    },
  );
  assert.equal(job.status, 'failed');
  assert.equal(job.error?.code, 'timeout');
  assert.ok(await waitFor(() => sofficeProcessesFor(dir).length === 0, 2000));
});

test('I-OFF-12 cancelling a conversion leaves no soffice and no output', { skip }, async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'c.pptx');
  copyFileSync(fixture('office/slides.pptx'), src);
  const h = jobHarness(dir);
  const spec: JobSpec = {
    op: 'convert',
    inputs: [{ path: src, format: 'pptx' }],
    to: 'pdf',
    options: {},
    outputDir: null,
  };
  const { ids } = await h.queue.enqueue([spec]);
  while (h.queue.get(ids[0] as string)?.status !== 'running')
    await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 300));
  const started = Date.now();
  h.queue.cancel(ids);
  const [job] = await h.waitFor(ids);
  const ms = Date.now() - started;
  t.diagnostic(`R-08 LibreOffice cancel ${ms} ms`);
  assert.ok(job?.status === 'cancelled' || job?.status === 'done');
  if (job?.status === 'cancelled') {
    assert.ok(ms < 2000, `R-08: ${ms} ms`);
    assert.deepEqual(
      (await listTree(dir)).filter((f) => !f.startsWith('journal-')),
      ['c.pptx'],
    );
  }
  assert.ok(await waitFor(() => sofficeProcessesFor(dir).length === 0, 2000));
  const pids = 'pids' in h.pool ? (h.pool as unknown as { pids: number[] }).pids : [];
  assert.ok(await waitFor(() => pids.every((p) => !processAlive(p)), 2000));
});

test('I-OFF-13 a corrupt docx fails with engine-failed or input-corrupt, not a hang', {
  skip,
}, async (t) => {
  const started = Date.now();
  const { job } = await convert(t, 'office/corrupt.docx', 'docx', 'pdf');
  assert.equal(job.status, 'failed');
  assert.ok(['engine-failed', 'input-corrupt'].includes(job.error?.code ?? ''), job.error?.code);
  assert.ok(Date.now() - started < 60_000);
});

test("I-OFF-14 the user's own LibreOffice profile is not touched", {
  skip: skip || (process.platform === 'win32' ? 'HOME-based profile check' : false),
}, async (t) => {
  const home = await tempDir(t, 'duckvert-home-');
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    const { job } = await convert(t, 'office/text.odt', 'odt', 'pdf');
    ok(job);
  } finally {
    process.env.HOME = before;
  }
  assert.ok(!existsSync(join(home, '.config', 'libreoffice')), 'a profile appeared in HOME');
});

test('I-OFF-15 works with LibreOffice installed in a path containing spaces', {
  skip: skip || (process.platform === 'win32' ? 'POSIX check (symlinked install)' : false),
}, async (t) => {
  if (!soffice) return;
  const base = await tempDir(t, 'duckvert lo spaced ');
  let spaced: string;
  if (process.platform === 'darwin') {
    // Symlink the .app bundle inside a folder whose name contains spaces.
    const appBundle = dirname(dirname(dirname(soffice)));
    const holder = join(base, 'Libre Office');
    mkdirSync(holder, { recursive: true });
    const link = join(holder, basename(appBundle));
    symlinkSync(appBundle, link);
    spaced = join(link, 'Contents', 'MacOS', basename(soffice));
  } else {
    const root = dirname(dirname(soffice));
    const link = join(base, 'Libre Office');
    symlinkSync(root, link);
    spaced = join(link, basename(dirname(soffice)), basename(soffice));
  }
  const dir = await tempDir(t);
  const src = join(dir, 's.odt');
  copyFileSync(fixture('office/text.odt'), src);
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: src, format: 'odt' }],
      to: 'pdf',
      options: {},
      outputDir: null,
    },
    dir,
    {
      libreoffice: {
        available: async () => ({
          soffice: spaced,
          profileDir: join(tmpdir(), `duckvert-test-lo-spaced-${process.pid}`),
        }),
        requestInstall: () => {},
      },
    },
  );
  ok(job);
});

test('X-WIN-05 soffice.com is used and its exit code is read', {
  skip: process.platform !== 'win32' ? 'Windows only' : skip,
}, () => {
  assert.ok(soffice?.toLowerCase().endsWith('soffice.com'));
  const r = spawnSync(soffice ?? '', ['--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /LibreOffice/);
});

test('I-PIP-14 with LibreOffice missing, office jobs wait while image jobs finish; after install they run', {
  skip,
}, async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir, 'w.docx');
  const img = join(dir, 'i.png');
  copyFileSync(fixture('office/text.docx'), doc);
  copyFileSync(fixture('gradient.png'), img);
  let present = false;
  let asked = 0;
  const h = jobHarness(dir, {
    libreoffice: {
      available: async () =>
        present && soffice
          ? { soffice, profileDir: join(tmpdir(), `duckvert-test-lo-profile-${process.pid}`) }
          : null,
      requestInstall: () => {
        asked++;
      },
    },
  });
  const { ids } = await h.queue.enqueue([
    {
      op: 'convert',
      inputs: [{ path: doc, format: 'docx' }],
      to: 'pdf',
      options: {},
      outputDir: null,
    },
    {
      op: 'convert',
      inputs: [{ path: img, format: 'png' }],
      to: 'jpg',
      options: {},
      outputDir: null,
    },
  ]);
  const [, image] = await Promise.all([
    new Promise((r) => setTimeout(r, 10)),
    h.waitFor([ids[1] as string]),
  ]);
  ok(image?.[0] as Job);
  assert.equal(h.queue.get(ids[0] as string)?.status, 'waiting-engine');
  assert.equal(asked, 1);
  present = true;
  h.queue.engineInstalled();
  const [office] = await h.waitFor([ids[0] as string]);
  ok(office as Job);
  assert.ok(existsSync(join(dir, 'w.pdf')));
});

test('office fixtures exist', () => {
  mkdirSync(join(tmpdir(), 'duckvert-noop'), { recursive: true });
  assert.ok(existsSync(fixture('office/text.docx')));
});
