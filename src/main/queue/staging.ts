// Staging folders live inside the destination (.duckvert-partial-<jobId>), so committing is a
// rename on the same file system. A journal in the user-data folder lists the live ones so a
// crash leaves nothing behind after the next start.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { ConvertError } from '../../shared/jobs.ts';
import { fsError } from './errors.ts';

export const STAGING_PREFIX = '.duckvert-partial-';

export interface Staging {
  create(jobId: string, destDir: string): Promise<string>;
  remove(stagingDir: string): Promise<void>;
  /** Start-up: delete every folder the journal still lists. */
  cleanupLeftovers(): Promise<string[]>;
  live(): string[];
}

export interface StagingOptions {
  journalFile: string;
  /** Mark a folder hidden (Windows); no-op elsewhere. */
  hide?: (dir: string) => Promise<void>;
  log?: { warn(message: string, data?: unknown): void };
}

export async function checkWritableDir(dir: string): Promise<void> {
  let s: Awaited<ReturnType<typeof stat>>;
  try {
    s = await stat(dir);
  } catch (err) {
    throw fsError(err, 'permission-denied', `use the output folder ${dir}`);
  }
  if (!s.isDirectory())
    throw new ConvertError('permission-denied', `The output location ${dir} is not a folder.`);
  try {
    await access(dir, constants.W_OK);
  } catch {
    throw new ConvertError(
      'permission-denied',
      `The app is not allowed to write to ${dir}. Choose another output folder.`,
    );
  }
}

export function createStaging(options: StagingOptions): Staging {
  const live = new Set<string>();
  let chain: Promise<void> = Promise.resolve();

  const saveJournal = () => {
    const snapshot = JSON.stringify([...live]);
    chain = chain.then(async () => {
      const tmp = `${options.journalFile}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, snapshot);
        await rename(tmp, options.journalFile);
      } catch (err) {
        options.log?.warn('could not write the staging journal', err);
        await rm(tmp, { force: true }).catch(() => {});
      }
    });
    return chain;
  };

  return {
    live: () => [...live],
    async create(jobId, destDir) {
      await checkWritableDir(destDir);
      const dir = join(destDir, `${STAGING_PREFIX}${jobId}`);
      // Journal first: if the app dies right after mkdir, the next start still knows the folder.
      live.add(dir);
      await saveJournal();
      try {
        // Not recursive: an existing entry (or a symlink planted under this name) makes it fail.
        await mkdir(dir);
      } catch (err) {
        live.delete(dir);
        await saveJournal();
        throw fsError(err, 'permission-denied', `create a working folder in ${destDir}`);
      }
      await options.hide?.(dir).catch(() => {});
      return dir;
    },
    async remove(stagingDir) {
      try {
        await rm(stagingDir, { recursive: true, force: true, maxRetries: 3 });
        live.delete(stagingDir);
      } catch (err) {
        // A folder that became read-only keeps the staging folder itself, but its contents can
        // still go. The journal keeps the entry so the next start removes the rest.
        options.log?.warn(`could not remove ${stagingDir}; emptying it instead`, err);
        try {
          for (const entry of await readdir(stagingDir)) {
            await rm(join(stagingDir, entry), { recursive: true, force: true });
          }
        } catch {
          // Nothing more can be done now.
        }
      }
      await saveJournal();
    },
    async cleanupLeftovers() {
      // Temporary journal files from a save that was interrupted.
      const journalDir = dirname(options.journalFile);
      const journalName = basename(options.journalFile);
      for (const name of await readdir(journalDir).catch(() => [] as string[])) {
        if (name.startsWith(`${journalName}.`) && name.endsWith('.tmp')) {
          await rm(join(journalDir, name), { force: true }).catch(() => {});
        }
      }
      let listed: unknown = [];
      try {
        listed = JSON.parse(await readFile(options.journalFile, 'utf8'));
      } catch {
        listed = [];
      }
      const removed: string[] = [];
      if (Array.isArray(listed)) {
        for (const entry of listed) {
          if (typeof entry !== 'string' || !basename(entry).startsWith(STAGING_PREFIX)) continue;
          try {
            const s = await lstat(entry);
            if (s.isSymbolicLink()) continue;
            await rm(entry, { recursive: true, force: true });
            removed.push(entry);
          } catch {
            // Already gone, or on a drive that is not mounted: nothing to do.
          }
        }
      }
      await saveJournal();
      return removed;
    },
  };
}
