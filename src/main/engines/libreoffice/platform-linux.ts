// Linux: the official package is a tar.gz of .deb files. Each .deb is an ar archive whose
// data.tar.* member holds the files; the system tar unpacks both layers.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../../../converters/lib/spawn.ts';
import { readArMembers } from './ar.ts';

export function outerTarArgs(archive: string, dir: string): string[] {
  return ['-xzf', archive, '-C', dir];
}

export function innerTarArgs(dataTar: string, dir: string): string[] {
  return ['-xf', dataTar, '-C', dir];
}

async function findDebs(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await findDebs(p)));
    else if (e.name.endsWith('.deb')) out.push(p);
  }
  return out.sort();
}

export async function extractLinux(
  archive: string,
  target: string,
  work: string,
  signal: AbortSignal,
): Promise<void> {
  await mkdir(work, { recursive: true });
  await mkdir(target, { recursive: true });
  await run('tar', outerTarArgs(archive, work), { signal });
  const debs = await findDebs(work);
  if (debs.length === 0) throw new Error('The package contains no .deb files.');
  for (const deb of debs) {
    const data = await readFile(deb);
    const member = readArMembers(data).find((m) => m.name.startsWith('data.tar'));
    if (!member) continue;
    const dataTar = join(work, `${member.name}`);
    await writeFile(dataTar, data.subarray(member.offset, member.offset + member.size));
    await run('tar', innerTarArgs(dataTar, target), { signal });
    await rm(dataTar, { force: true });
  }
}

export const LINUX_PACKAGE_HINT =
  'The downloaded LibreOffice could not start on this system. Install it from your distribution instead: "sudo dnf install libreoffice" (Fedora) or "sudo apt install libreoffice" (Ubuntu, Debian).';
