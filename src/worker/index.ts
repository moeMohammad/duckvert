// utilityProcess entry. Runs one conversion at a time on behalf of main.
const port = process.parentPort;

port.on('message', () => {
  // The run loop arrives with the queue (M1).
});

port.postMessage({ type: 'ready' });
