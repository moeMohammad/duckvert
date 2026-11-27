// Electron on Linux links the system GLib and leaks its symbols into every process; sharp's
// prebuilt native libvips carries its own GLib, and mixing the two crashes the worker
// (electron/electron#46323, unfixed as of Electron 45). Loading it with RTLD_DEEPBIND trades
// that for an allocator clash, so on Linux the worker refuses sharp's native binary, and sharp
// falls back to its WebAssembly build (@img/sharp-wasm32, part of sharp's own dependency tree).
import { createRequire } from 'node:module';

interface NodeModuleInternals {
  _extensions: Record<string, (module: { exports: unknown }, filename: string) => void>;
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
  Module._extensions['.node'] = (module, filename) => {
    if (/[\\/]@img[\\/]sharp-linux/.test(filename)) throw new Error(NATIVE_SHARP_DISABLED);
    original(module, filename);
  };
}
