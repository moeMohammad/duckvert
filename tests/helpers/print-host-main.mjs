// Electron main process for integration tests: the app's real print host, driven over stdin.
// One JSON request per line; each answer is a line starting with "@@print ".
// No top-level await: in an ESM main, Electron holds back "ready" until the module has loaded.
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { app } from 'electron';

const say = (m) => process.stdout.write(`@@print ${JSON.stringify(m)}\n`);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const { createPrintHost } = await import('../../src/main/host/print-to-pdf.ts');
  const { createPrintWindow } = await import('../../src/main/host/print-window.ts');
  const host = createPrintHost({
    createWindow: createPrintWindow,
    writeFile: (p, d) => writeFile(p, d),
    ...(process.env.DUCKVERT_PRINT_TIMEOUT_MS
      ? { timeoutMs: Number(process.env.DUCKVERT_PRINT_TIMEOUT_MS) }
      : {}),
  });
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    const r = JSON.parse(line);
    host.printToPdf(r.htmlPath, r.outPath, r.page, r.folders).then(
      () => say({ id: r.id, ok: true }),
      (err) =>
        say({ id: r.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  });
  lines.on('close', () => {
    host.close();
    app.quit();
  });
  say({ ready: true });
});
