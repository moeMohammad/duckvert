// Runs LibreOffice for one file into a private folder inside staging and returns the output.
// LibreOffice can exit 0 without writing anything, so the output is checked, not the exit code.
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ConvertError } from '../../shared/jobs.ts';
import { sofficeConvertArgs } from '../../shared/soffice.ts';
import type { RunContext } from '../types.ts';
import { runEngine } from './engine.ts';

export const DEFAULT_OFFICE_TIMEOUT_MS = 300_000;

export async function runSoffice(
  ctx: RunContext,
  o: { input: string; stagingDir: string; filter: string; inFilter?: string; output: string },
): Promise<string> {
  const soffice = ctx.engines.soffice;
  const profileDir = ctx.engines.loProfileDir;
  if (!soffice || !profileDir)
    throw new ConvertError('engine-missing', 'LibreOffice is required for this conversion.');
  const outDir = join(o.stagingDir, '.lo-out');
  await mkdir(outDir, { recursive: true });
  ctx.progress(null);
  let result: Awaited<ReturnType<typeof runEngine>>;
  let sawCorrupt = false;
  const loggedCtx: RunContext = {
    ...ctx,
    log(line) {
      if (/Unspecified Application Error|could not be loaded/i.test(line)) sawCorrupt = true;
      ctx.log(line);
    },
  };
  try {
    result = await runEngine(
      loggedCtx,
      soffice,
      sofficeConvertArgs({
        profileDir,
        filter: o.filter,
        outDir,
        input: o.input,
        platform: process.platform,
        ...(o.inFilter ? { inFilter: o.inFilter } : {}),
      }),
      {
        timeoutMs: ctx.engines.officeTimeoutMs ?? DEFAULT_OFFICE_TIMEOUT_MS,
        errorCode: 'engine-failed',
        // soffice exits 1 for a document it cannot open; the output check below decides.
        allowExitCodes: [0, 1],
        captureStdout: true,
      },
    );
  } catch (err) {
    // A document damaged badly enough makes LibreOffice abort ("Unspecified Application Error").
    // On macOS a long stack trace follows it, pushing the line out of spawn's short message tail.
    if (
      err instanceof ConvertError &&
      err.code === 'engine-failed' &&
      (sawCorrupt || /Unspecified Application Error|could not be loaded/i.test(err.message))
    ) {
      throw new ConvertError(
        'input-corrupt',
        'LibreOffice could not open this document. It may be damaged or in an unsupported variant.',
      );
    }
    throw err;
  }
  // Only a file with the target's extension counts: on a failed export LibreOffice can leave
  // its own temporary file (lu*.tmp) behind in the folder.
  const ext = `.${o.filter.split(':')[0]}`;
  const produced = (await readdir(outDir)).filter(
    (n) => !n.startsWith('.') && n.toLowerCase().endsWith(ext),
  );
  const first = produced[0];
  if (!first) {
    // LibreOffice reports an unreadable document as "source file could not be loaded".
    const said = `${result.stdout}\n${result.stderrTail.join('\n')}`;
    if (said.trim() !== '') ctx.log(said.trim());
    if (result.code === 1 || /could not be loaded|General Error|loading failed/i.test(said)) {
      throw new ConvertError(
        'input-corrupt',
        'LibreOffice could not open this document. It may be damaged or in an unsupported variant.',
      );
    }
    throw new ConvertError(
      'engine-failed',
      'LibreOffice finished without writing a file. The document may be damaged or protected.',
    );
  }
  const path = join(outDir, first);
  if ((await stat(path)).size === 0)
    throw new ConvertError('engine-failed', 'LibreOffice wrote an empty file.');
  await rename(path, o.output);
  await rm(outDir, { recursive: true, force: true });
  return o.output;
}
