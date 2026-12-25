// Checks GitHub for a newer release, and on the user's word downloads, verifies and installs it
// (IMPLEMENTATION.md section 23). Electron-free: index.ts passes in fetch, the downloader, the
// platform steps and the clock, so tests drive it with fakes.
import {
  compareVersions,
  type InstallKind,
  initialUpdateStatus,
  parseChecksums,
  releaseAssetName,
  type UpdateStatus,
} from '../../shared/update.ts';
import type { InstallCheck } from './platform-update.ts';
import {
  CHECKSUMS_NAME,
  fetchLatestRelease,
  fetchSmallText,
  type Release,
  SIGNATURE_NAME,
  verifyChecksums,
} from './release.ts';

/** First check after start-up, then this often while the app stays open. */
export const FIRST_CHECK_MS = 10_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export interface DownloadRequest {
  url: string;
  dest: string;
  size: number;
  sha256: string;
  signal: AbortSignal;
  onProgress(fraction: number): void;
}

export interface UpdaterDeps {
  current: string;
  install: InstallCheck;
  fetch: typeof fetch;
  apiUrl: string;
  publicKey: string;
  /** http: allowed (tests against a local server only). */
  allowHttp?: boolean;
  /** Where the release file is saved before it is applied. */
  target(kind: InstallKind, name: string): string;
  download(request: DownloadRequest): Promise<void>;
  apply(kind: InstallKind, file: string): Promise<void>;
  /** Conversions are running: installing would stop them. */
  busy(): boolean;
  emit(status: UpdateStatus): void;
  log(message: string, detail?: unknown): void;
  now(): number;
  setTimer(fn: () => void, ms: number): { cancel(): void };
}

export class UpdateRefusal extends Error {}

export const UPDATE_BUSY = 'Finish or stop the running conversions before updating.';

export function createUpdater(d: UpdaterDeps) {
  let status = initialUpdateStatus(d.current);
  let release: Release | null = null;
  let timer: { cancel(): void } | null = null;
  let checking: Promise<UpdateStatus> | null = null;
  const abort = new AbortController();

  const set = (patch: Partial<UpdateStatus>) => {
    status = { ...status, ...patch };
    d.emit(status);
  };

  const assetFor = (r: Release) =>
    d.install.kind === null
      ? undefined
      : r.assets.find((a) => a.name === releaseAssetName(r.version, d.install.kind as InstallKind));

  async function runCheck(): Promise<UpdateStatus> {
    if (status.state === 'downloading' || status.state === 'installing') return status;
    set({ state: 'checking', detail: null });
    try {
      const latest = await fetchLatestRelease({
        fetch: d.fetch,
        url: d.apiUrl,
        signal: abort.signal,
        allowHttp: d.allowHttp ?? false,
      });
      const newer = latest !== null && compareVersions(latest.version, d.current) > 0;
      release = newer ? latest : null;
      if (!newer || !latest) {
        set({ state: 'up-to-date', latest: latest?.version ?? null, checkedAt: d.now() });
        return status;
      }
      const asset = assetFor(latest);
      const detail =
        d.install.kind === null
          ? d.install.detail
          : asset
            ? null
            : 'This release has no installer for this system. Download it from the release page.';
      set({
        state: 'available',
        latest: latest.version,
        pageUrl: latest.pageUrl,
        canInstall: asset !== undefined,
        detail,
        progress: null,
        checkedAt: d.now(),
      });
      d.log(`update ${latest.version} is available`, { canInstall: asset !== undefined });
    } catch (err) {
      d.log('update check failed', err);
      set({
        state: 'error',
        detail: 'Duckvert could not reach GitHub to check for updates.',
        checkedAt: d.now(),
      });
    }
    return status;
  }

  return {
    status: (): UpdateStatus => status,

    /** One check at a time; a second call joins the running one. */
    check(): Promise<UpdateStatus> {
      checking ??= runCheck().finally(() => {
        checking = null;
      });
      return checking;
    },

    /** Downloads, verifies and applies the update found by the last check. */
    async install(): Promise<void> {
      const r = release;
      const kind = d.install.kind;
      const asset = r ? assetFor(r) : undefined;
      if (!r || !kind || !asset || !status.canInstall) {
        throw new UpdateRefusal('There is no update that Duckvert can install by itself.');
      }
      if (status.state === 'downloading' || status.state === 'installing') return;
      if (d.busy()) {
        set({ detail: UPDATE_BUSY });
        throw new UpdateRefusal(UPDATE_BUSY);
      }
      set({ state: 'downloading', progress: 0, detail: null });
      try {
        const find = (name: string) => {
          const a = r.assets.find((x) => x.name === name);
          if (!a) throw new Error(`the release has no ${name}`);
          return a;
        };
        const [sums, signature] = await Promise.all([
          fetchSmallText({
            fetch: d.fetch,
            url: find(CHECKSUMS_NAME).url,
            max: 64 * 1024,
            signal: abort.signal,
          }),
          fetchSmallText({
            fetch: d.fetch,
            url: find(SIGNATURE_NAME).url,
            max: 1024,
            signal: abort.signal,
          }),
        ]);
        if (!verifyChecksums(sums, signature, d.publicKey)) {
          throw new Error('the release signature is not valid');
        }
        const sha256 = parseChecksums(sums).get(asset.name);
        if (!sha256) throw new Error(`${asset.name} is not in the signed checksum list`);
        const file = d.target(kind, asset.name);
        await d.download({
          url: asset.url,
          dest: file,
          size: asset.size,
          sha256,
          signal: abort.signal,
          onProgress: (fraction) => set({ progress: fraction }),
        });
        // The queue stays usable during the download, and applying the update quits the app.
        if (d.busy()) throw new UpdateRefusal(UPDATE_BUSY);
        set({ state: 'installing', progress: 1 });
        d.log(`installing update ${r.version}`, { kind, file });
        await d.apply(kind, file);
      } catch (err) {
        if (err instanceof UpdateRefusal) {
          set({ state: 'available', progress: null, detail: err.message });
          throw err;
        }
        d.log('update failed', err);
        set({
          state: 'error',
          progress: null,
          detail: `The update could not be installed: ${err instanceof Error ? err.message : String(err)}.`,
        });
        throw err;
      }
    },

    /** Turns the automatic checks on or off. */
    schedule(enabled: boolean): void {
      timer?.cancel();
      timer = null;
      if (!enabled) return;
      const next = (ms: number) => {
        timer = d.setTimer(() => {
          void this.check().finally(() => next(CHECK_EVERY_MS));
        }, ms);
      };
      next(status.checkedAt === null ? FIRST_CHECK_MS : CHECK_EVERY_MS);
    },

    dispose(): void {
      timer?.cancel();
      timer = null;
      abort.abort();
    },
  };
}

export type Updater = ReturnType<typeof createUpdater>;
