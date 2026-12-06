// A fake LibreOffice package for install-flow tests (Linux layout): a tar.gz holding
// DEBS/*.deb, whose data.tar.xz holds opt/libreoffice26.8/program/soffice — a shell script that
// answers --version and "converts" by writing a small file named like LibreOffice would.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FAKE_SOFFICE_SCRIPT = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "LibreOffice 26.8.3.1 fake"; exit 0; fi
outdir=""; filter=""; last=""
while [ $# -gt 0 ]; do
  case "$1" in
    --outdir) outdir="$2"; shift ;;
    --convert-to) filter="$2"; shift ;;
    *) last="$1" ;;
  esac
  shift
done
ext="\${filter%%:*}"
name=$(basename "$last"); stem="\${name%.*}"
mkdir -p "$outdir"
printf '%%PDF-1.4\\n%%fake output\\n' > "$outdir/$stem.$ext"
exit 0
`;

function header(name: string, size: number): Buffer {
  return Buffer.from(
    `${`${name}/`.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(size).padEnd(10)}\`\n`,
    'latin1',
  );
}

export function arArchive(members: [string, Buffer][]): Buffer {
  const parts: Buffer[] = [Buffer.from('!<arch>\n', 'latin1')];
  for (const [name, data] of members) {
    parts.push(header(name, data.length), data);
    if (data.length % 2) parts.push(Buffer.from('\n'));
  }
  return Buffer.concat(parts);
}

function tar(args: string[], cwd: string) {
  const r = spawnSync('tar', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tar ${args.join(' ')}: ${r.stderr}`);
}

export interface FakePackage {
  archive: Buffer;
  sha256: string;
  fileName: string;
  /** A working fake soffice outside any package, for "choose existing install". */
  soffice: string;
}

export function makeFakeLibreOffice(workDir: string): FakePackage {
  mkdirSync(workDir, { recursive: true });
  const standalone = join(workDir, 'standalone-soffice');
  writeFileSync(standalone, FAKE_SOFFICE_SCRIPT);
  chmodSync(standalone, 0o755);

  if (process.platform === 'darwin') {
    const dmgRoot = join(workDir, 'dmg-root');
    const macosDir = join(dmgRoot, 'LibreOffice.app', 'Contents', 'MacOS');
    mkdirSync(macosDir, { recursive: true });
    writeFileSync(join(macosDir, 'soffice'), FAKE_SOFFICE_SCRIPT);
    chmodSync(join(macosDir, 'soffice'), 0o755);
    const fileName = 'LibreOffice_26.8.3.1_MacOS_aarch64.dmg';
    const dmg = join(workDir, fileName);
    const r = spawnSync(
      '/usr/bin/hdiutil',
      ['create', '-volname', 'LibreOffice', '-srcfolder', dmgRoot, '-ov', '-format', 'UDZO', dmg],
      { encoding: 'utf8' },
    );
    if (r.status !== 0) throw new Error(`hdiutil create failed: ${r.stderr}`);
    const archive = readFileSync(dmg);
    return {
      archive,
      sha256: createHash('sha256').update(archive).digest('hex'),
      fileName,
      soffice: standalone,
    };
  }

  const root = join(workDir, 'root');
  const program = join(root, 'opt', 'libreoffice26.8', 'program');
  mkdirSync(program, { recursive: true });
  writeFileSync(join(program, 'soffice'), FAKE_SOFFICE_SCRIPT);
  chmodSync(join(program, 'soffice'), 0o755);
  tar(['-cJf', join(workDir, 'data.tar.xz'), '.'], root);
  mkdirSync(join(workDir, 'control'), { recursive: true });
  writeFileSync(join(workDir, 'control', 'control'), 'Package: fake\n');
  tar(['-cJf', join(workDir, 'control.tar.xz'), '.'], join(workDir, 'control'));
  const deb = arArchive([
    ['debian-binary', Buffer.from('2.0\n')],
    ['control.tar.xz', readFileSync(join(workDir, 'control.tar.xz'))],
    ['data.tar.xz', readFileSync(join(workDir, 'data.tar.xz'))],
  ]);
  const debs = join(workDir, 'pkg', 'LibreOffice_26.8.3.1_Linux_x86-64_deb', 'DEBS');
  mkdirSync(debs, { recursive: true });
  writeFileSync(join(debs, 'libreoffice-fake.deb'), deb);
  const fileName = 'LibreOffice_26.8.3.1_Linux_x86-64_deb.tar.gz';
  tar(
    ['-czf', join(workDir, fileName), 'LibreOffice_26.8.3.1_Linux_x86-64_deb'],
    join(workDir, 'pkg'),
  );
  const archive = readFileSync(join(workDir, fileName));
  return {
    archive,
    sha256: createHash('sha256').update(archive).digest('hex'),
    fileName,
    soffice: standalone,
  };
}

export function fakeLock(url: string, pkg: FakePackage, sha256 = pkg.sha256): string {
  return JSON.stringify({
    libreoffice: {
      version: '26.8.3',
      build: '26.8.3.1',
      platforms: {
        [`${process.platform}-${process.arch}`]: { url, sha256, size: pkg.archive.length },
      },
    },
  });
}
