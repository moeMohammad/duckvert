// A worker process for tests: the app's real worker loop and runners in a plain Node child,
// talking over the IPC channel instead of Electron's parentPort. DUCKVERT_TEST_CRASH_ON makes
// it abort (as a native crash would) when an input path contains that text.
import { RUNNERS } from '../../src/converters/runners.ts';
import { createWorkerLoop } from '../../src/worker/loop.ts';

const crashOn = process.env.DUCKVERT_TEST_CRASH_ON;
const send = (m: unknown) => process.send?.(m);
const loop = createWorkerLoop({ runners: RUNNERS, post: send, exit: (c) => process.exit(c) });
process.on('message', (m: { type?: string; request?: { inputs: { path: string }[] } }) => {
  if (crashOn && m.type === 'run' && m.request?.inputs.some((i) => i.path.includes(crashOn)))
    process.abort();
  loop.handle(m);
});
send({ type: 'ready' });
