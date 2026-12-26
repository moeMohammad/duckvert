// How this copy of Duckvert was installed, and how each kind replaces itself with a downloaded
// update (IMPLEMENTATION.md section 23). Paths that belong to one OS are built with path.posix or
// path.win32, so the unit tests give the same answers on every OS.
import { posix, win32 } from 'node:path';
import type { InstallKind } from '../../shared/update.ts';

export type InstallCheck = { kind: InstallKind } | { kind: null; detail: string };

export interface DetectInput {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  execPath: string;
  env: Record<string, string | undefined>;
  exists(path: string): boolean;
  writable(dir: string): boolean;
}

const MANUAL = 'Download it from the release page and install it the way you installed this copy.';

/** The macOS bundle that holds `execPath` (…/Duckvert.app/Contents/MacOS/Duckvert). */
export function macBundle(execPath: string): string | null {
  const bundle = posix.dirname(posix.dirname(posix.dirname(execPath)));
  return bundle.endsWith('.app') ? bundle : null;
}

export function detectInstall(o: DetectInput): InstallCheck {
  if (!o.isPackaged) return { kind: null, detail: 'This is a development build.' };
  if (o.platform === 'win32') {
    // The NSIS installer leaves its uninstaller beside the program; a copied folder has none.
    const dir = win32.dirname(o.execPath);
    if (o.exists(win32.join(dir, 'Uninstall Duckvert.exe'))) return { kind: 'nsis' };
    return {
      kind: null,
      detail: `This copy was not installed with the Duckvert installer. ${MANUAL}`,
    };
  }
  if (o.platform === 'darwin') {
    const bundle = macBundle(o.execPath);
    if (!bundle) return { kind: null, detail: MANUAL };
    if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) {
      return {
        kind: null,
        detail: 'Duckvert is running from the disk image. Drag it to Applications first.',
      };
    }
    if (!o.writable(posix.dirname(bundle))) {
      return {
        kind: null,
        detail: `Duckvert may not replace itself in ${posix.dirname(bundle)}. ${MANUAL}`,
      };
    }
    return { kind: 'mac-bundle' };
  }
  if (o.platform === 'linux') {
    const image = o.env.APPIMAGE;
    if (image && posix.isAbsolute(image) && o.writable(posix.dirname(image))) {
      return { kind: 'appimage' };
    }
    if (image) return { kind: null, detail: `Duckvert may not replace ${image}. ${MANUAL}` };
    return { kind: null, detail: `This copy was installed by a package or from source. ${MANUAL}` };
  }
  return { kind: null, detail: MANUAL };
}

/** Where the downloaded file goes: beside the AppImage (so the swap is a rename), else updates/. */
export function downloadTarget(
  kind: InstallKind,
  name: string,
  o: { updatesDir: string; appImage: string | undefined; join(...parts: string[]): string },
): string {
  if (kind === 'appimage' && o.appImage) return posix.join(posix.dirname(o.appImage), `.${name}`);
  return o.join(o.updatesDir, name);
}

/** The bundle inside the release dmg (productName in electron-builder.yml). */
export const DMG_APP = 'Duckvert.app';

/** Silent per-user install that closes the running Duckvert and starts the new one. */
export function nsisArgs(): string[] {
  return ['/S', '--updated', '--force-run'];
}

export interface ApplyDeps {
  execPath: string;
  env: Record<string, string | undefined>;
  spawnDetached(command: string, args: string[]): Promise<void>;
  extractMac(dmg: string, target: string, work: string, app: string): Promise<void>;
  mkdtemp(prefix: string): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  /** Restart this program once this process has quit. */
  relaunch(): void;
  /** Start the program at `path` as this process quits. */
  startOnQuit(path: string): void;
  quit(): void;
}

/** Replaces this copy with the verified file and restarts. If it throws, the old copy is in place. */
export async function applyUpdate(kind: InstallKind, file: string, d: ApplyDeps): Promise<void> {
  if (kind === 'nsis') {
    // The installer waits for this process to go, installs over it and starts the new version.
    await d.spawnDetached(file, nsisArgs());
    d.quit();
    return;
  }
  if (kind === 'mac-bundle') {
    const bundle = macBundle(d.execPath);
    if (!bundle) throw new Error('the application bundle could not be found');
    // Copied out next to the bundle, so both swaps are renames on one volume. The old bundle
    // stays in the work folder until the next start removes it. The dmg always holds
    // Duckvert.app; it takes the running bundle's name, so a renamed bundle stays renamed.
    const work = await d.mkdtemp(posix.join(posix.dirname(bundle), '.duckvert-update-'));
    await d.extractMac(file, work, posix.join(work, 'mnt'), DMG_APP);
    const old = posix.join(work, 'old.app');
    await d.rename(bundle, old);
    try {
      await d.rename(posix.join(work, DMG_APP), bundle);
    } catch (err) {
      await d.rename(old, bundle);
      throw err;
    }
    d.relaunch();
    d.quit();
    return;
  }
  const image = d.env.APPIMAGE;
  if (!image) throw new Error('the AppImage path is not known');
  await d.chmod(file, 0o755);
  await d.rename(file, image);
  d.startOnQuit(image);
  d.quit();
}

/** Folders a previous macOS update left beside the bundle, to remove at start-up. */
export function leftoverPattern(name: string): boolean {
  return /^\.duckvert-update-/.test(name);
}
