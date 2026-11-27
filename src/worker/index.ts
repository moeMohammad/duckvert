// utilityProcess entry: wires the message loop to the parent port.
import { RUNNERS } from '../converters/runners.ts';
import { createWorkerLoop } from './loop.ts';

const port = process.parentPort;
const loop = createWorkerLoop({
  runners: RUNNERS,
  post: (message) => port.postMessage(message),
  exit: (code) => process.exit(code),
});

port.on('message', (event) => loop.handle(event.data));
port.postMessage({ type: 'ready' });
