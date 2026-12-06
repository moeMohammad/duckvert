import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { fakeLock, makeFakeLibreOffice } from '../helpers/fake-libreoffice.ts';
import { type FixtureServer, httpFixtureServer } from '../helpers/http-server.ts';
import { FIXTURES_DIR, GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, type Launched, launch, stubOpenDialog } from './app.ts';

test.skip(
  process.platform === 'win32',
  'the fake LibreOffice package covers Linux (.tar.gz) and macOS (.dmg)',
);

let run: Launched;
let dir: string;
let server: FixtureServer;
let lockFile: string;
let pkg: ReturnType<typeof makeFakeLibreOffice>;

async function start(opts: { badHash?: boolean; stall?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-eng-'));
  pkg = makeFakeLibreOffice(join(dir, 'pkg-work'));
  server = await httpFixtureServer();
  server.file(`/${pkg.fileName}`, pkg.archive);
  // Half the archive: the fake package is only about 1 KB, so a fixed byte count may never stall.
  if (opts.stall) server.set({ stallAfter: Math.floor(pkg.archive.length / 2) });
  lockFile = join(dir, 'lock.json');
  writeFileSync(
    lockFile,
    fakeLock(server.url(`/${pkg.fileName}`), pkg, opts.badHash ? 'f'.repeat(64) : pkg.sha256),
  );
  run = await launch({ env: { DUCKVERT_TEST_LO: 'missing', DUCKVERT_TEST_LOCK: lockFile } });
}

test.afterEach(async () => {
  await run?.close();
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
});

function files(): { docx: string; png: string } {
  const docx = join(dir, 'report.docx');
  const png = join(dir, 'pic.png');
  copyFileSync(join(FIXTURES_DIR, 'office', 'text.docx'), docx);
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), png);
  return { docx, png };
}

const row = (name: string) => run.page.locator('.file-row', { hasText: name });
const dialog = () => run.page.getByRole('dialog', { name: 'LibreOffice is needed' });

async function startOfficeJob(withImage = false) {
  const f = files();
  await addFiles(run, withImage ? [f.docx, f.png] : [f.docx]);
  await run.page.getByLabel('Target format for report.docx').selectOption('pdf');
  if (withImage) await run.page.getByLabel('Target format for pic.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Start' }).click();
}

test('E-ENG-01 an office job without LibreOffice shows the dialog with size and source; the row waits', async () => {
  await start();
  await startOfficeJob();
  await expect(dialog()).toBeVisible();
  await expect(dialog()).toContainText('127.0.0.1');
  await expect(dialog()).toContainText(/Download: \d/);
  await expect(row('report.docx')).toContainText('Waiting for LibreOffice');
});

test('E-ENG-02 Not now fails the office row; an image row in the same batch finishes', async () => {
  await start();
  await startOfficeJob(true);
  await dialog().getByRole('button', { name: 'Not now' }).click();
  await expect(row('report.docx')).toContainText('LibreOffice is required');
  await expect(row('pic.png')).toContainText('Done', { timeout: 20_000 });
});

test('E-ENG-03 choosing an existing install runs the job; an invalid path shows an error and keeps the dialog', async () => {
  await start();
  await startOfficeJob();
  const notLo = join(dir, 'not-libreoffice.txt');
  writeFileSync(notLo, 'hello');
  await stubOpenDialog(run.app, [notLo]);
  await dialog().getByRole('button', { name: 'Choose existing install…' }).click();
  await expect(dialog().getByRole('alert')).toBeVisible();
  await expect(dialog()).toBeVisible();
  await stubOpenDialog(run.app, [pkg.soffice]);
  await dialog().getByRole('button', { name: 'Choose existing install…' }).click();
  await expect(dialog()).toBeHidden();
  await expect(row('report.docx')).toContainText('Done', { timeout: 20_000 });
});

test('E-ENG-04 Download installs from the server; the job runs and Settings shows the private copy', async () => {
  await start();
  await startOfficeJob();
  await dialog().getByRole('button', { name: 'Download' }).click();
  await expect(row('report.docx')).toContainText('Done', { timeout: 30_000 });
  expect(existsSync(join(dir, 'report.pdf'))).toBe(true);
  await run.page.getByRole('button', { name: 'Settings' }).click();
  // The About section's licence text also says "Engines", so match the section by its heading.
  await expect(run.page.getByRole('region', { name: 'Engines' })).toContainText('Private copy');
});

test('E-ENG-05 cancelling the download returns to the dialog and installs nothing', async () => {
  await start({ stall: true });
  await startOfficeJob();
  await dialog().getByRole('button', { name: 'Download' }).click();
  await expect(dialog().getByRole('button', { name: 'Cancel download' })).toBeVisible();
  await dialog().getByRole('button', { name: 'Cancel download' }).click();
  await expect(dialog().getByRole('button', { name: 'Download' })).toBeVisible();
  expect(existsSync(join(run.userData, 'engines', 'libreoffice', '26.8.3'))).toBe(false);
});

test('E-ENG-06 a wrong hash shows a failure with a manual-install link', async () => {
  await start({ badHash: true });
  await startOfficeJob();
  await dialog().getByRole('button', { name: 'Download' }).click();
  await expect(dialog().getByRole('alert')).toContainText(/checksum/i, { timeout: 20_000 });
  await expect(
    dialog().getByRole('button', { name: 'Download LibreOffice yourself' }),
  ).toBeVisible();
});

test('E-ENG-07 Settings → Engines: Remove deletes the private copy', async () => {
  await start();
  await startOfficeJob();
  await dialog().getByRole('button', { name: 'Download' }).click();
  await expect(row('report.docx')).toContainText('Done', { timeout: 30_000 });
  await run.page.getByRole('button', { name: 'Settings' }).click();
  await run.page.getByRole('button', { name: 'Remove private copy' }).click();
  await expect(run.page.locator('.engine-list')).toContainText('Not found');
  expect(existsSync(join(run.userData, 'engines', 'libreoffice', '26.8.3'))).toBe(false);
});
