// Electron on Linux links the system GLib and leaks its symbols into every process; sharp's
// prebuilt native libvips carries its own GLib, and mixing the two crashes the worker
// (electron/electron#46323, unfixed as of Electron 45). Loading it with RTLD_DEEPBIND trades
// that for an allocator clash, so on Linux the worker refuses sharp's native binary, and sharp
// falls back to its WebAssembly build (@img/sharp-wasm32, listed in package.json's optionalDependencies).
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

interface NodeModuleInternals {
  _extensions: Record<string, (module: { exports: unknown }, filename: string) => void>;
  _initPaths(): void;
}

export const NATIVE_SHARP_DISABLED =
  'Native sharp is disabled under Electron on Linux (electron/electron#46323)';

export function installNativeHook(
  platform: NodeJS.Platform = process.platform,
  electron = process.versions.electron,
): void {
  if (platform !== 'linux' || !electron) return;
  const require = createRequire(import.meta.url);
  const Module = require('node:module') as NodeModuleInternals;
  const original = Module._extensions['.node'];
  if (!original) return;
  // In the packaged app the WebAssembly build ships outside the archive (electron-builder.yml).
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  if (resources && existsSync(join(resources, 'sharp-wasm', 'node_modules'))) {
    // NODE_PATH is read only by _initPaths; it affects this worker's module lookup alone.
    process.env.NODE_PATH = join(resources, 'sharp-wasm', 'node_modules');
    Module._initPaths();
  }
  Module._extensions['.node'] = (module, filename) => {
    if (/[\\/]@img[\\/]sharp-linux/.test(filename)) throw new Error(NATIVE_SHARP_DISABLED);
    original(module, filename);
  };
}
