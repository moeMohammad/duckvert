// Plays an engine for process-handling tests. Driven entirely by its arguments:
//   --echo-args            print the received arguments as JSON on stdout
//   --print <line>         print a line on stdout (repeatable)
//   --stderr <line>        print a line on stderr (repeatable)
//   --stderr-bytes <n>     write n bytes of noise to stderr
//   --sleep <ms>           wait before continuing
//   --spawn-child          start a grandchild that sleeps for a minute; prints "child-pid=<pid>"
//   --ignore-term          ignore SIGTERM and SIGINT
//   --write <file> <text>  write a file
//   --read-stdin           read stdin to the end and print how many bytes arrived
//   --exit <code>          exit with this code (default 0)
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
let exitCode = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  switch (a) {
    case '--echo-args':
      process.stdout.write(`${JSON.stringify(args)}\n`);
      break;
    case '--print':
      process.stdout.write(`${args[++i]}\n`);
      break;
    case '--stderr':
      process.stderr.write(`${args[++i]}\n`);
      break;
    case '--stderr-bytes': {
      let left = Number(args[++i]);
      const chunk = Buffer.alloc(64 * 1024, 'x');
      while (left > 0) {
        const part = chunk.subarray(0, Math.min(left, chunk.length));
        if (!process.stderr.write(part)) await new Promise((r) => process.stderr.once('drain', r));
        left -= part.length;
      }
      break;
    }
    case '--sleep':
      await sleep(Number(args[++i]));
      break;
    case '--spawn-child': {
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
        stdio: 'ignore',
      });
      process.stdout.write(`child-pid=${child.pid}\n`);
      break;
    }
    case '--ignore-term':
      process.on('SIGTERM', () => {});
      process.on('SIGINT', () => {});
      break;
    case '--write':
      writeFileSync(args[i + 1], args[i + 2]);
      i += 2;
      break;
    case '--read-stdin': {
      let n = 0;
      for await (const chunk of process.stdin) n += chunk.length;
      process.stdout.write(`stdin-bytes=${n}\n`);
      break;
    }
    case '--exit':
      exitCode = Number(args[++i]);
      break;
    default:
      break;
  }
}
process.exitCode = exitCode;
