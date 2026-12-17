// Linux only: copies sharp's WebAssembly build and every package it depends on into
// out/sharp-wasm/<name>, which electron-builder ships as resources/sharp-wasm/node_modules
// (electron-builder.yml). npm lists @img/sharp-wasm32 as extraneous, so electron-builder's own
// dependency walk leaves it out. Its dependencies are found the way Node resolves them, because
// where npm puts them (hoisted or nested under @img/sharp-wasm32) differs between npm versions.
// Run by `npm run build` after electron-vite.
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageDir } from './licenses.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** Copies `name` and its installed dependencies into `dest`; returns the package names copied. */
export function stageSharpWasm(root = ROOT, dest = join(root, 'out', 'sharp-wasm')) {
  rmSync(dest, { recursive: true, force: true });
  const copied = new Map();
  const visit = (name, from) => {
    const dir = packageDir(name, from);
    if (!dir) return;
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const seen = copied.get(pkg.name);
    if (seen === pkg.version) return;
    if (seen) throw new Error(`${pkg.name} is needed at both ${seen} and ${pkg.version}.`);
    copied.set(pkg.name, pkg.version);
    // Nested node_modules are staged as packages of their own, side by side.
    cpSync(dir, join(dest, pkg.name), {
      recursive: true,
      filter: (src) => basename(src) !== 'node_modules',
    });
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }))
      visit(dep, dir);
  };
  visit('@img/sharp-wasm32', root);
  if (!copied.has('@img/sharp-wasm32')) throw new Error('@img/sharp-wasm32 is not installed.');
  return [...copied.keys()].sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'linux') process.exit(0);
  const names = stageSharpWasm();
  const where = join('out', 'sharp-wasm');
  console.log(`sharp-wasm: ${names.join(', ')} staged in ${where}`);
  if (!existsSync(join(ROOT, where, '@img', 'sharp-wasm32', 'package.json')))
    throw new Error('staging sharp-wasm failed');
}
