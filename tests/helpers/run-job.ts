// Runs jobs through the real registry, queue, runners, staging and commit code, without
// Electron: runners execute in this process through the same worker loop the app uses.

import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { DESCRIPTORS } from '../../src/converters/descriptors.ts';
import { RUNNERS } from '../../src/converters/runners.ts';
import type { EnginePaths, RunMessage, WorkerResult } from '../../src/converters/types.ts';
import { ensureOfflineProfile } from '../../src/main/engines/libreoffice/profile.ts';
import { checkPrintCall } from '../../src/main/host/print-call.ts';
import { commitOutputs } from '../../src/main/queue/commit.ts';
import { createQueue, type LibreOfficeGate, type PoolLike } from '../../src/main/queue/queue.ts';
import { createStaging } from '../../src/main/queue/staging.ts';
import { createRegistry } from '../../src/main/registry.ts';
import type { Job, JobEvent, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { defaultSettings, type Settings } from '../../src/shared/settings.ts';
import { createWorkerLoop } from '../../src/worker/loop.ts';
import { FFMPEG } from './engines.ts';
import { fixture } from './fixtures.ts';
import { testSoffice } from './libreoffice.ts';
import { testPrintHost } from './print-host.ts';
import { tempDir } from './temp.ts';

/** A pool that runs each job in this process, one worker loop per job. */
export function inProcessPool(): PoolLike & { pids: number[] } {
  const pids: number[] = [];
  return {
    pids,
    run(_lane, message: RunMessage, callbacks) {
      let done = false;
      const loop = createWorkerLoop({
        runners: RUNNERS,
        post: (m) => {
          if (done) return;
          if (m.type === 'progress') callbacks.onProgress(m.fraction, m.note);
          else if (m.type === 'log') callbacks.onLog(m.line);
          else if (m.type === 'spawned') pids.push(m.pid);
          else if (m.type === 'host-call') {
            // The same checks main applies, then the real print window in a helper Electron.
            const reply = (ok: boolean, error?: string) =>
              loop.handle({
                type: 'host-result',
                callId: m.callId,
                ok,
                ...(error ? { error } : {}),
              });
            const call = checkPrintCall(m.args, message.request);
            if (m.method !== 'printToPdf' || !call.ok) {
              reply(false, call.ok ? `Unknown host method ${m.method}` : call.error);
              return;
            }
            testPrintHost()
              .then((h) => h.printToPdf(call.htmlPath, call.outPath, call.page, call.folders))
              .then(
                () => reply(true),
                (err: unknown) => reply(false, err instanceof Error ? err.message : String(err)),
              );
          } else if (m.type === 'result') {
            done = true;
            const { type: _t, jobId: _j, ...result } = m;
            callbacks.onResult(result as WorkerResult);
          }
        },
        exit: () => {},
      });
      loop.handle(message);
      return { cancel: () => loop.handle({ type: 'cancel', jobId: message.jobId }) };
    },
  };
}

export interface RunJobOptions {
  /** Run jobs in real worker processes (see node-worker.ts) instead of in this process. */
  pool?: PoolLike;
  settings?: Partial<Settings>;
  engines?: Partial<EnginePaths>;
  libreoffice?: LibreOfficeGate;
  /** Default true. Long runs (the soak) turn it off: every progress event would be kept. */
  keepEvents?: boolean;
}

export interface Harness {
  queue: ReturnType<typeof createQueue>;
  events: JobEvent[];
  pool: PoolLike;
  waitFor(ids: string[]): Promise<Job[]>;
}

let counter = 0;

export function jobHarness(dataDir: string, options: RunJobOptions = {}): Harness {
  const settings: Settings = { ...defaultSettings(), ...options.settings };
  const events: JobEvent[] = [];
  const pool = options.pool ?? inProcessPool();
  const waiters: (() => void)[] = [];
  const queue = createQueue({
    registry: createRegistry(DESCRIPTORS),
    pool,
    staging: createStaging({
      journalFile: join(dataDir, `journal-${process.pid}-${counter++}.json`),
    }),
    commit: commitOutputs,
    settings: () => settings,
    engines: () => ({
      ffmpeg: FFMPEG.ffmpeg,
      ffprobe: FFMPEG.ffprobe,
      // Under the 180 s test timeout, so a stuck conversion fails with its log instead.
      officeTimeoutMs: 120_000,
      ...options.engines,
    }),
    libreoffice: options.libreoffice ?? {
      available: async () => {
        const soffice = testSoffice();
        if (!soffice) return null;
        const profileDir = join(tmpdir(), `duckvert-test-lo-profile-${process.pid}`);
        await ensureOfflineProfile(profileDir);
        return { soffice, profileDir };
      },
      requestInstall: () => {},
    },
    emit: (e) => {
      if (options.keepEvents !== false) events.push(e);
      for (const w of waiters.splice(0)) w();
    },
    cores: cpus().length,
    platform: process.platform,
    statBytes: async (p) => (await stat(p)).size,
    newId: () => `t${process.pid}x${counter++}`,
  });
  const waitFor = async (ids: string[]): Promise<Job[]> => {
    for (;;) {
      const jobs = ids.map((id) => queue.get(id));
      if (jobs.every((j) => j && ['done', 'failed', 'cancelled'].includes(j.status)))
        return jobs as Job[];
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  return { queue, events, pool, waitFor };
}

/** A convert job with default options, writing next to the source. */
export function spec(
  path: string,
  from: string,
  to: string,
  extra: Partial<JobSpec> = {},
): JobSpec {
  return {
    op: 'convert',
    inputs: [{ path, format: from }],
    to,
    options: {},
    outputDir: null,
    ...extra,
  };
}

export async function runJob(
  spec: JobSpec,
  dataDir: string,
  options: RunJobOptions = {},
): Promise<Job> {
  const h = jobHarness(dataDir, options);
  const r = await h.queue.enqueue([spec]);
  if (r.rejected.length > 0) {
    const rej = r.rejected[0];
    throw new Error(`job rejected: ${rej?.code} ${rej?.message}`);
  }
  const [job] = await h.waitFor(r.ids);
  return job as Job;
}

/** Copies a fixture (or the file at an absolute path) into a fresh folder and converts it there. */
export async function convert(
  t: Parameters<typeof tempDir>[0],
  name: string,
  from: string,
  to: string,
  options: Record<string, OptionValue> = {},
  op: JobSpec['op'] = 'convert',
) {
  const dir = await tempDir(t);
  const src = join(dir, basename(name));
  copyFileSync(isAbsolute(name) ? name : fixture(name), src);
  const job = await runJob(spec(src, from, to, { op, options }), dir);
  return { job, out: job.outputs[0]?.path ?? '', dir, src };
}

export function ok(job: Job): void {
  assert.equal(job.status, 'done', JSON.stringify(job.error));
}
