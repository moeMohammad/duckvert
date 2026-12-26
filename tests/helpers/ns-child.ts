// Runs conversions inside a namespace prepared by tests/integration/hardening.test.ts (no
// network, a tiny disk, a read-only /tmp) and prints one JSON line with the results.
//   ns-child.ts convert <work dir> <json [[fixture, from, to], …]>
//   ns-child.ts disk-full <small dir> <png>   (to BMP, then to TIFF with 64 KB left)
import { copyFileSync, mkdirSync, readdirSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './fixtures.ts';
import { runJob, spec } from './run-job.ts';

const [mode, dir, arg] = process.argv.slice(2);
if (!mode || !dir || !arg) throw new Error('usage: ns-child.ts <mode> <dir> <arg>');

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
  const attempt = async (to: string) => {
    const job = await runJob(spec(input, 'png', to), join(process.cwd(), '.cache', 'r13-data'));
    return { status: job.status, code: job.error?.code, left: readdirSync(dir).sort() };
  };
  const ffmpeg = await attempt('bmp');
  // The TIFF is only 200 KB, and Node writes it, not an engine.
  const free = statfsSync(dir);
  writeFileSync(join(dir, 'filler'), Buffer.alloc(free.bavail * free.bsize - 64 * 1024));
  const node = await attempt('tiff');
  console.log(JSON.stringify({ ffmpeg, node }));
}
process.exit(0);
