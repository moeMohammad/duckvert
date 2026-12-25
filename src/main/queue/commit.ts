// Moves finished outputs from staging to their final names. Main alone chooses names.
import * as fsp from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { JobInput, JobOutput, Op, Warning } from '../../shared/jobs.ts';
import {
  multiOutputNames,
  type NameRules,
  nameKey,
  outputStem,
  pickFreeName,
  sanitizeSegment,
  singleOutputName,
} from '../../shared/naming.ts';
import type { ConflictRule } from '../../shared/settings.ts';
import { fsError } from './errors.ts';

export interface CommitRequest {
  op: Op;
  inputs: JobInput[];
  destDir: string;
  outputs: string[];
  keepNames?: boolean;
  onConflict: ConflictRule;
  rules: NameRules;
}

export interface CommitResult {
  outputs: JobOutput[];
  warnings: Warning[];
}

const MAX_ATTEMPTS = 1000;

/** File operations used by commit; a plain object so tests can simulate failures (ENOSPC). */
export const commitFs = {
  mkdir: fsp.mkdir,
  open: fsp.open,
  readdir: fsp.readdir,
  rename: fsp.rename,
  stat: fsp.stat,
  rm: fsp.rm,
};

/** Move src over a name reserved with 'wx'; if the move fails, give the name back. */
async function moveOverReserved(src: string, reserved: string): Promise<void> {
  try {
    await commitFs.rename(src, reserved);
  } catch (err) {
    await commitFs.rm(reserved, { force: true }).catch(() => {});
    throw err;
  }
}

function extOf(file: string): string {
  return extname(file).replace(/^\./, '');
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await commitFs.readdir(dir);
  } catch (err) {
    throw fsError(err, 'permission-denied', 'read the output folder');
  }
}

function samePath(a: string, b: string, rules: NameRules): boolean {
  return nameKey(resolve(a), rules) === nameKey(resolve(b), rules);
}

/** Reserve a free name with an exclusive create, so two jobs never pick the same one. */
async function reserveFree(dir: string, desired: string, rules: NameRules): Promise<string> {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const name = pickFreeName(desired, await namesIn(dir), rules);
    const target = join(dir, name);
    try {
      const handle = await commitFs.open(target, 'wx');
      await handle.close();
      return target;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  throw new Error('no free name');
}

async function exists(dir: string, name: string, rules: NameRules): Promise<boolean> {
  const key = nameKey(name, rules);
  return (await namesIn(dir)).some((n) => nameKey(n, rules) === key);
}

/** Place one file. Returns its final path, or null when skipped. */
async function placeFile(
  src: string,
  dir: string,
  desired: string,
  rule: ConflictRule,
  req: CommitRequest,
): Promise<string | null> {
  const name = sanitizeSegment(desired, req.rules);
  const direct = join(dir, name);
  if (rule === 'overwrite' && !req.inputs.some((i) => samePath(i.path, direct, req.rules))) {
    await commitFs.rename(src, direct);
    return direct;
  }
  if (rule === 'skip') {
    if (await exists(dir, name, req.rules)) return null;
    try {
      const handle = await commitFs.open(direct, 'wx');
      await handle.close();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
      throw err;
    }
    await moveOverReserved(src, direct);
    return direct;
  }
  // 'rename', and 'overwrite' that would replace one of this job's own sources.
  const target = await reserveFree(dir, name, req.rules);
  await moveOverReserved(src, target);
  return target;
}

async function placeFolder(
  dir: string,
  stem: string,
  rule: ConflictRule,
  req: CommitRequest,
): Promise<string | null> {
  const name = sanitizeSegment(stem, req.rules);
  if (rule === 'overwrite') {
    const target = join(dir, name);
    await commitFs.mkdir(target, { recursive: true });
    return target;
  }
  if (rule === 'skip' && (await exists(dir, name, req.rules))) return null;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const free = pickFreeName(name, await namesIn(dir), req.rules, 'folder');
    const target = join(dir, free);
    try {
      await commitFs.mkdir(target);
      return target;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      if (rule === 'skip') return null;
    }
  }
  throw new Error('no free folder name');
}

export async function commitOutputs(req: CommitRequest): Promise<CommitResult> {
  const warnings: Warning[] = [];
  const outputs: JobOutput[] = [];
  const firstName = basename(req.inputs[0]?.path ?? 'output');
  try {
    if (req.outputs.length === 1) {
      const src = req.outputs[0] as string;
      const desired = singleOutputName(req.op, firstName, extOf(src), req.rules);
      const placed = await placeFile(src, req.destDir, desired, req.onConflict, req);
      if (placed === null) {
        warnings.push({
          code: 'skipped-existing',
          message: `${desired} already exists, so nothing was written.`,
        });
      } else {
        outputs.push({ path: placed, bytes: (await commitFs.stat(placed)).size });
      }
      return { outputs, warnings };
    }
    const stem = outputStem(req.op, firstName);
    const folder = await placeFolder(req.destDir, stem, req.onConflict, req);
    if (folder === null) {
      warnings.push({
        code: 'skipped-existing',
        message: `The folder ${stem} already exists, so nothing was written.`,
      });
      return { outputs, warnings };
    }
    // The outputs of one job share a format, so one extension decides how far the stem is cut.
    const numbered = multiOutputNames(
      sanitizeSegment(stem, req.rules),
      extOf(req.outputs[0] ?? ''),
      req.outputs.length,
    );
    const used = new Set<string>();
    for (let i = 0; i < req.outputs.length; i++) {
      const src = req.outputs[i] as string;
      const desired = req.keepNames ? basename(src) : (numbered[i] as string);
      let name = sanitizeSegment(desired, req.rules);
      // Two kept names can become equal; an output must never replace another of the same job.
      if (used.has(nameKey(name, req.rules))) name = pickFreeName(name, used, req.rules);
      used.add(nameKey(name, req.rules));
      const target = join(folder, name);
      await commitFs.rename(src, target);
      outputs.push({ path: target, bytes: (await commitFs.stat(target)).size });
    }
    return { outputs, warnings };
  } catch (err) {
    throw fsError(err, 'internal', 'save the result');
  }
}

/** Destination folder for a job: the chosen output folder, or the first input's folder. */
export function destinationFor(outputDir: string | null, inputs: JobInput[]): string {
  return outputDir ?? dirname(inputs[0]?.path ?? '.');
}
