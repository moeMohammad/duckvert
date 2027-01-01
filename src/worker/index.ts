// utilityProcess entry: wires the message loop to the parent port. The runners (and with them
// sharp's native module) are loaded only after the native-module hook is in place.
import { installNativeHook } from './native-hook.ts';

installNativeHook();
const { RUNNERS } = await import('../converters/runners.ts');
const { createWorkerLoop, parentAlive } = await import('./loop.ts');

const port = process.parentPort;
const loop = createWorkerLoop({
  runners: RUNNERS,
  post: (message) => port.postMessage(message),
  exit: (code) => process.exit(code),
  preview: async (path, page) =>
    (await import('../converters/lib/pdf-preview.ts')).previewPdf(path, page),
});

port.on('message', (event) => loop.handle(event.data));
port.postMessage({ type: 'ready' });

// If main dies without cancelling (killed, crashed), stop at once instead of finishing the file.
const parent = process.ppid;
setInterval(() => {
  if (!parentAlive(parent)) loop.orphaned();
}, 2000).unref();
