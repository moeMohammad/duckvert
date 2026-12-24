// Runs the test files named in $FILES, $REPEAT times, for .github/workflows/try.yml. Files under
// tests/e2e run with Playwright against a fresh build, all others with node --test.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The commands for one round, as argument arrays (no shell sees the inputs). */
export function commandsFor(files, name) {
  if (files.length === 0) throw new Error('Name at least one test file in FILES.');
  for (const f of files) {
    if (!/^(src|tests)\/[\w./-]+\.(test|spec)\.ts$/.test(f) || f.includes('..'))
      throw new Error(`Not a test file of this repository: ${f}`);
  }
  const e2e = files.filter((f) => f.startsWith('tests/e2e/'));
  const node = files.filter((f) => !f.startsWith('tests/e2e/'));
  const commands = [];
  if (node.length > 0)
    commands.push([
      '--test',
      '--test-concurrency=4',
      '--test-timeout=180000',
      ...(name ? [`--test-name-pattern=${name}`] : []),
      ...node,
    ]);
  if (e2e.length > 0)
    commands.push([
      'node_modules/@playwright/test/cli.js',
      'test',
      ...(name ? [`--grep=${name}`] : []),
      ...e2e,
    ]);
  return commands;
}

function run(command, args) {
  console.log(`> ${command} ${args.join(' ')}`);
  return spawnSync(command, args, { stdio: 'inherit' }).status === 0;
}

/** Print and e2e tests open windows, so Linux runners need a display. */
function node(args) {
  return process.platform === 'linux'
    ? run('xvfb-run', ['-a', process.execPath, ...args])
    : run(process.execPath, args);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = (process.env.FILES ?? '').split(/\s+/).filter(Boolean);
  const commands = commandsFor(files, process.env.NAME ?? '');
  for (const f of files) if (!existsSync(f)) throw new Error(`${f} does not exist.`);
  const repeat = Number(process.env.REPEAT ?? '1') || 1;
  const e2e = files.some((f) => f.startsWith('tests/e2e/'));
  // What `npm run build` does first; the licence file and the Linux sharp build follow it.
  if (e2e) {
    const steps = [
      ['node_modules/electron-vite/bin/electron-vite.js', 'build'],
      ['scripts/licenses.mjs'],
      ['scripts/stage-sharp-wasm.mjs'],
    ];
    for (const step of steps) if (!run(process.execPath, step)) process.exit(1);
  }
  let failed = 0;
  for (let i = 1; i <= repeat; i++) {
    console.log(`Round ${i} of ${repeat}`);
    if (!commands.map((c) => node(c)).every(Boolean)) failed++;
  }
  console.log(`${repeat - failed} of ${repeat} rounds passed.`);
  process.exit(failed > 0 ? 1 : 0);
}
