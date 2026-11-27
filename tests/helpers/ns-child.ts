// Runs conversions inside a namespace prepared by tests/integration/hardening.test.ts (no
// network, a tiny disk, a read-only /tmp) and prints one JSON line with the results.
//   ns-child.ts convert <work dir> <json [[fixture, from, to], …]>
//   ns-child.ts disk-full <small dir> <png>
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { JobSpec } from '../../src/shared/jobs.ts';
import { fixture } from './fixtures.ts';
import { runJob } from './run-job.ts';

const [mode, dir, arg] = process.argv.slice(2);
if (!mode || !dir || !arg) throw new Error('usage: ns-child.ts <mode> <dir> <arg>');

const spec = (path: string, from: string, to: string): JobSpec => ({
  op: 'convert',
  inputs: [{ path, format: from }],
  to,
  options: {},
  outputDir: null,
});

if (mode === 'convert') {
  const cases = JSON.parse(arg) as [string, string, string][];
  const data = join(dir, 'app-data');
  mkdirSync(data, { recursive: true });
  const out: { name: string; status: string; error?: string }[] = [];
  for (const [name, from, to] of cases) {
    const sub = join(dir, `${from}-${to}`);
    mkdirSync(sub, { recursive: true });
    const input = join(sub, name.split('/').pop() ?? name);
    copyFileSync(fixture(name), input);
    const job = await runJob(spec(input, from, to), data);
    out.push({
      name: `${name} → ${to}`,
      status: job.status,
      ...(job.error ? { error: `${job.error.code}: ${job.error.message}` } : {}),
    });
  }
  console.log(JSON.stringify(out));
} else if (mode === 'disk-full') {
  const input = join(dir, 'huge.png');
  copyFileSync(arg, input);
  // The app data lives elsewhere, so only the output can run out of space.
  const job = await runJob(spec(input, 'png', 'bmp'), join(process.cwd(), '.cache', 'r13-data'));
  console.log(
    JSON.stringify({ status: job.status, code: job.error?.code, left: readdirSync(dir).sort() }),
  );
}
process.exit(0);
