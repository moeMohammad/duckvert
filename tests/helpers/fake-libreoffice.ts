// A fake LibreOffice package for install-flow tests:
// - Linux: a tar.gz holding DEBS/*.deb, whose data.tar.xz holds opt/libreoffice26.8/program/soffice
// - macOS: a .dmg holding LibreOffice.app/Contents/MacOS/soffice
// - Windows: a real .msi (built with built-in csc.exe, makecab.exe and WindowsInstaller COM)
//   holding program/soffice.com, unpacked by `msiexec /a`
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

const FAKE_SOFFICE_CS = `using System;
using System.IO;
class FakeSoffice {
  static int Main(string[] args) {
    if (args.Length > 0 && args[0] == "--version") {
      Console.WriteLine("LibreOffice 26.8.3.1 fake");
      return 0;
    }
    string outdir = "", filter = "", last = "";
    for (int i = 0; i < args.Length; i++) {
      if (args[i] == "--outdir" && i + 1 < args.Length) outdir = args[++i];
      else if (args[i] == "--convert-to" && i + 1 < args.Length) filter = args[++i];
      else last = args[i];
    }
    string ext = filter.Split(':')[0];
    string stem = Path.GetFileNameWithoutExtension(last);
    Directory.CreateDirectory(outdir);
    File.WriteAllText(Path.Combine(outdir, stem + "." + ext), "%PDF-1.4\\n%fake output\\n");
    return 0;
  }
}
`;

const BUILD_MSI_PS1 = `$ErrorActionPreference = 'Stop'
$msiPath = $env:DUCKVERT_FAKE_MSI
$cabPath = $env:DUCKVERT_FAKE_CAB
$fileSize = [int]$env:DUCKVERT_FAKE_SIZE
function Call($obj, $name, $comArgs) {
  $obj.GetType().InvokeMember($name, [Reflection.BindingFlags]::InvokeMethod, $null, $obj, $comArgs)
}
$installer = New-Object -ComObject WindowsInstaller.Installer
# 3 = msiOpenDatabaseModeCreate (new database; committed with $db.Commit())
$db = Call $installer 'OpenDatabase' @($msiPath, 3)
function Exec($sql) {
  $v = Call $db 'OpenView' @($sql)
  Call $v 'Execute' $null | Out-Null
  Call $v 'Close' $null | Out-Null
}
Exec 'CREATE TABLE \`Property\` (\`Property\` CHAR(72) NOT NULL, \`Value\` LONGCHAR NOT NULL PRIMARY KEY \`Property\`)'
Exec 'CREATE TABLE \`Directory\` (\`Directory\` CHAR(72) NOT NULL, \`Directory_Parent\` CHAR(72), \`DefaultDir\` CHAR(255) NOT NULL PRIMARY KEY \`Directory\`)'
Exec 'CREATE TABLE \`Component\` (\`Component\` CHAR(72) NOT NULL, \`ComponentId\` CHAR(38), \`Directory_\` CHAR(72) NOT NULL, \`Attributes\` SHORT NOT NULL, \`Condition\` CHAR(255), \`KeyPath\` CHAR(72) PRIMARY KEY \`Component\`)'
Exec 'CREATE TABLE \`File\` (\`File\` CHAR(72) NOT NULL, \`Component_\` CHAR(72) NOT NULL, \`FileName\` CHAR(255) NOT NULL, \`FileSize\` LONG NOT NULL, \`Version\` CHAR(72), \`Language\` CHAR(20), \`Attributes\` SHORT, \`Sequence\` SHORT NOT NULL PRIMARY KEY \`File\`)'
Exec 'CREATE TABLE \`Feature\` (\`Feature\` CHAR(38) NOT NULL, \`Feature_Parent\` CHAR(38), \`Title\` CHAR(64), \`Description\` CHAR(255), \`Display\` SHORT, \`Level\` SHORT NOT NULL, \`Directory_\` CHAR(72), \`Attributes\` SHORT NOT NULL PRIMARY KEY \`Feature\`)'
Exec 'CREATE TABLE \`FeatureComponents\` (\`Feature_\` CHAR(38) NOT NULL, \`Component_\` CHAR(72) NOT NULL PRIMARY KEY \`Feature_\`, \`Component_\`)'
Exec 'CREATE TABLE \`Media\` (\`DiskId\` SHORT NOT NULL, \`LastSequence\` SHORT NOT NULL, \`DiskPrompt\` CHAR(64), \`Cabinet\` CHAR(255), \`VolumeLabel\` CHAR(32), \`Source\` CHAR(72) PRIMARY KEY \`DiskId\`)'
Exec 'CREATE TABLE \`AdminExecuteSequence\` (\`Action\` CHAR(72) NOT NULL, \`Condition\` CHAR(255), \`Sequence\` SHORT PRIMARY KEY \`Action\`)'
Exec 'INSERT INTO \`Property\` (\`Property\`, \`Value\`) VALUES (''ProductCode'', ''{11111111-1111-1111-1111-111111111111}'')'
Exec 'INSERT INTO \`Property\` (\`Property\`, \`Value\`) VALUES (''ProductLanguage'', ''1033'')'
Exec 'INSERT INTO \`Property\` (\`Property\`, \`Value\`) VALUES (''ProductName'', ''FakeLibreOffice'')'
Exec 'INSERT INTO \`Property\` (\`Property\`, \`Value\`) VALUES (''ProductVersion'', ''26.8.3'')'
Exec 'INSERT INTO \`Property\` (\`Property\`, \`Value\`) VALUES (''Manufacturer'', ''DuckvertTest'')'
Exec 'INSERT INTO \`Directory\` (\`Directory\`, \`Directory_Parent\`, \`DefaultDir\`) VALUES (''TARGETDIR'', NULL, ''SourceDir'')'
Exec 'INSERT INTO \`Directory\` (\`Directory\`, \`Directory_Parent\`, \`DefaultDir\`) VALUES (''ProgramDir'', ''TARGETDIR'', ''program'')'
Exec 'INSERT INTO \`Component\` (\`Component\`, \`ComponentId\`, \`Directory_\`, \`Attributes\`, \`Condition\`, \`KeyPath\`) VALUES (''SofficeComp'', ''{22222222-2222-2222-2222-222222222222}'', ''ProgramDir'', 0, NULL, ''SofficeFile'')'
Exec ('INSERT INTO \`File\` (\`File\`, \`Component_\`, \`FileName\`, \`FileSize\`, \`Version\`, \`Language\`, \`Attributes\`, \`Sequence\`) VALUES (''SofficeFile'', ''SofficeComp'', ''soffice.com'', ' + $fileSize + ', NULL, NULL, 16384, 1)')
Exec 'INSERT INTO \`Feature\` (\`Feature\`, \`Feature_Parent\`, \`Title\`, \`Description\`, \`Display\`, \`Level\`, \`Directory_\`, \`Attributes\`) VALUES (''MainFeature'', NULL, ''Main'', ''Main'', 1, 1, ''ProgramDir'', 0)'
Exec 'INSERT INTO \`FeatureComponents\` (\`Feature_\`, \`Component_\`) VALUES (''MainFeature'', ''SofficeComp'')'
Exec 'INSERT INTO \`Media\` (\`DiskId\`, \`LastSequence\`, \`DiskPrompt\`, \`Cabinet\`, \`VolumeLabel\`, \`Source\`) VALUES (1, 1, NULL, ''#data.cab'', NULL, NULL)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''CostInitialize'', NULL, 800)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''FileCost'', NULL, 900)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''CostFinalize'', NULL, 1000)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''InstallValidate'', NULL, 1400)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''InstallInitialize'', NULL, 1500)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''InstallAdminPackage'', NULL, 3900)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''InstallFiles'', NULL, 4000)'
Exec 'INSERT INTO \`AdminExecuteSequence\` (\`Action\`, \`Condition\`, \`Sequence\`) VALUES (''InstallFinalize'', NULL, 6600)'
$v = Call $db 'OpenView' @('INSERT INTO \`_Streams\` (\`Name\`, \`Data\`) VALUES (''data.cab'', ?)')
$rec = Call $installer 'CreateRecord' @(1)
Call $rec 'SetStream' @(1, $cabPath) | Out-Null
Call $v 'Execute' @($rec) | Out-Null
Call $v 'Close' $null | Out-Null
$si = $db.GetType().InvokeMember('SummaryInformation', [Reflection.BindingFlags]::GetProperty, $null, $db, @(20))
foreach ($pair in @(@(1, 1252), @(2, 'FakeLibreOffice'), @(3, 'FakeLibreOffice'), @(4, 'DuckvertTest'), @(7, 'Intel;1033'), @(9, '{33333333-3333-3333-3333-333333333333}'), @(14, 200), @(15, 2))) {
  $si.GetType().InvokeMember('Property', [Reflection.BindingFlags]::SetProperty, $null, $si, $pair) | Out-Null
}
Call $si 'Persist' $null | Out-Null
Call $db 'Commit' $null | Out-Null
[Runtime.InteropServices.Marshal]::FinalReleaseComObject($si) | Out-Null
[Runtime.InteropServices.Marshal]::FinalReleaseComObject($db) | Out-Null
[Runtime.InteropServices.Marshal]::FinalReleaseComObject($installer) | Out-Null
[GC]::Collect()
[GC]::WaitForPendingFinalizers()
`;

/** An ar archive; names over 15 characters are stored the GNU or the BSD way. */
export function ar(members: [string, Buffer][], style: 'gnu' | 'bsd' = 'gnu'): Buffer {
  const parts: Buffer[] = [Buffer.from('!<arch>\n', 'latin1')];
  const longNames = members.filter(([n]) => n.length > 15);
  let table = '';
  const offsets = new Map<string, number>();
  if (style === 'gnu' && longNames.length > 0) {
    for (const [n] of longNames) {
      offsets.set(n, table.length);
      table += `${n}/\n`;
    }
    parts.push(header('//', table.length), Buffer.from(table, 'latin1'));
    if (table.length % 2) parts.push(Buffer.from('\n'));
  }
  for (const [name, data] of members) {
    let field = `${name}/`;
    let body = data;
    if (name.length > 15) {
      if (style === 'gnu') field = `/${offsets.get(name)}`;
      else {
        field = `#1/${Buffer.byteLength(name)}`;
        body = Buffer.concat([Buffer.from(name), data]);
      }
    }
    parts.push(header(field, body.length), body);
    if (body.length % 2) parts.push(Buffer.from('\n'));
  }
  return Buffer.concat(parts);
}

function header(name: string, size: number): Buffer {
  return Buffer.from(
    `${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(size).padEnd(10)}\`\n`,
    'latin1',
  );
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

  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot ?? 'C:\\Windows';
    const csc = [
      join(sysRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      join(sysRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
    ].find((p) => existsSync(p));
    if (!csc) throw new Error('csc.exe not found under SystemRoot\\Microsoft.NET');
    const cs = join(workDir, 'FakeSoffice.cs');
    const standalone = join(workDir, 'standalone-soffice.com');
    writeFileSync(cs, FAKE_SOFFICE_CS);
    const compiled = spawnSync(csc, ['/nologo', '/target:exe', `/out:${standalone}`, cs], {
      encoding: 'utf8',
    });
    if (compiled.status !== 0)
      throw new Error(`csc.exe failed: ${compiled.stdout}${compiled.stderr}`);
    const cabDir = join(workDir, 'cab');
    mkdirSync(cabDir, { recursive: true });
    const ddf = join(workDir, 'data.ddf');
    writeFileSync(
      ddf,
      [
        '.OPTION EXPLICIT',
        '.Set CabinetNameTemplate=data.cab',
        `.Set DiskDirectoryTemplate=${cabDir}`,
        '.Set Cabinet=on',
        '.Set Compress=on',
        `"${standalone}" SofficeFile`,
        '',
      ].join('\r\n'),
    );
    const makecab = spawnSync(join(sysRoot, 'System32', 'makecab.exe'), ['/F', ddf], {
      cwd: workDir,
      encoding: 'utf8',
    });
    if (makecab.status !== 0)
      throw new Error(`makecab.exe failed: ${makecab.stdout}${makecab.stderr}`);
    const fileName = 'LibreOffice_26.8.3.1_Win_x86-64.msi';
    const msiPath = join(workDir, fileName);
    const ps1 = join(workDir, 'build-msi.ps1');
    writeFileSync(ps1, BUILD_MSI_PS1);
    const built = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1],
      {
        env: {
          ...process.env,
          DUCKVERT_FAKE_MSI: msiPath,
          DUCKVERT_FAKE_CAB: join(cabDir, 'data.cab'),
          DUCKVERT_FAKE_SIZE: String(statSync(standalone).size),
        },
        encoding: 'utf8',
      },
    );
    if (built.status !== 0) throw new Error(`build-msi.ps1 failed: ${built.stdout}${built.stderr}`);
    const archive = readFileSync(msiPath);
    return {
      archive,
      sha256: createHash('sha256').update(archive).digest('hex'),
      fileName,
      soffice: standalone,
    };
  }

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
  const deb = ar([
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
