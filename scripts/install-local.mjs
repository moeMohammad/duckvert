// Packages the built app (`out/`, from `npm run build`) and installs it for the current user, so
// it shows in the app launcher and menus like any installed program. `npm run app:install`
// builds and then runs this; `npm run app:uninstall` (this script with --uninstall) takes it
// out again. `--no-package` installs the existing package in dist/ without packaging again
// (the K-11 test uses it).
//
// Linux: `electron-builder --dir`, then the app goes to ~/.local/opt/duckvert, with a desktop
//   entry and icons under $XDG_DATA_HOME (~/.local/share).
// macOS: `electron-builder --dir`, then Duckvert.app goes to ~/Applications.
// Windows: `electron-builder --win nsis`, then the per-user installer runs silently (/S): the
//   app goes to %LOCALAPPDATA%\Programs\duckvert with a Start menu shortcut, and appears in
//   Settings → Apps, where it can also be uninstalled.
//
// On Linux and macOS only files this script writes are replaced or removed, and the new copy is
// swapped in with a rename, so a running Duckvert keeps working until it is restarted.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readableMimeTypes } from '../src/main/shell-integration/catalogue.ts';
import { dataHome, desktopExecArg, linuxPaths } from '../src/main/shell-integration/linux.ts';
import { workflowPath } from '../src/main/shell-integration/macos.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const uninstall = process.argv.includes('--uninstall');
const packageFirst = !uninstall && !process.argv.includes('--no-package');
const home = homedir();

/** electron-builder through node and its CLI file: an argument array, no shell. */
function electronBuilder(args) {
  const cli = join(ROOT, 'node_modules', 'electron-builder', 'cli.js');
  const r = spawnSync(process.execPath, [cli, ...args, '--publish', 'never'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (r.status !== 0) throw new Error(`electron-builder failed (exit ${r.status}).`);
}

/**
 * Replace `target` with a copy of `source`: stage inside a hidden sibling folder, then swap by
 * renaming. Keeping the bundle's real name inside a dot-folder stops macOS Spotlight from caching
 * a `.new` folder name before the rename completes.
 */
function swapIn(source, target) {
  const name = basename(target);
  const staging = join(dirname(target), `.${name}.staging`);
  const fresh = join(staging, name);
  const old = join(staging, 'old');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  cpSync(source, fresh, { recursive: true, verbatimSymlinks: true });
  if (existsSync(target)) renameSync(target, old);
  renameSync(fresh, target);
  rmSync(staging, { recursive: true, force: true });
}

/** Run a desktop cache tool if it is installed; failures only cost a menu refresh. */
function refresh(cmd, args) {
  spawnSync(cmd, args, { stdio: 'ignore' });
}

async function linux() {
  const data = dataHome(process.env, home);
  const appDir = join(home, '.local', 'opt', 'duckvert');
  const exe = join(appDir, 'duckvert');
  const desktopFile = join(data, 'applications', 'duckvert.desktop');
  const hicolor = join(data, 'icons', 'hicolor');
  const sizes = [16, 32, 48, 64, 128, 256, 512];
  const iconFiles = [
    ...sizes.map((s) => join(hicolor, `${s}x${s}`, 'apps', 'duckvert.png')),
    join(hicolor, 'scalable', 'apps', 'duckvert.svg'),
  ];
  const link = join(home, '.local', 'bin', 'duckvert');
  const ourLink = () => {
    try {
      return lstatSync(link).isSymbolicLink() && readlinkSync(link) === exe;
    } catch {
      return false;
    }
  };

  if (uninstall) {
    // unlinkSync, not rmSync: rmSync quietly leaves a symlink whose target is gone.
    if (ourLink()) unlinkSync(link);
    // The right-click entries this copy wrote on first start (Dolphin, Nautilus, Nemo). A
    // package-installed Duckvert's entries point elsewhere and are left alone.
    for (const f of Object.values(linuxPaths(data))) {
      try {
        if (readFileSync(f, 'utf8').includes(exe)) rmSync(f, { force: true });
      } catch {}
    }
    rmSync(appDir, { recursive: true, force: true });
    rmSync(desktopFile, { force: true });
    for (const f of iconFiles) rmSync(f, { force: true });
  } else {
    if (packageFirst) electronBuilder(['--dir']);
    const built = join(ROOT, 'dist', 'linux-unpacked');
    if (!existsSync(join(built, 'duckvert')))
      throw new Error(
        'dist/linux-unpacked is missing; run "npm run app:install", which builds it first.',
      );
    swapIn(built, appDir);

    const icon = join(ROOT, 'resources', 'build', 'icon.png');
    for (const s of sizes) {
      const out = join(hicolor, `${s}x${s}`, 'apps', 'duckvert.png');
      mkdirSync(dirname(out), { recursive: true });
      await sharp(icon).resize(s, s).png().toFile(out);
    }
    mkdirSync(join(hicolor, 'scalable', 'apps'), { recursive: true });
    cpSync(
      join(ROOT, 'resources', 'build', 'icon.svg'),
      join(hicolor, 'scalable', 'apps', 'duckvert.svg'),
    );

    mkdirSync(dirname(desktopFile), { recursive: true });
    writeFileSync(
      desktopFile,
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Duckvert',
        'GenericName=File Converter',
        'Comment=Convert and compress files locally',
        `TryExec=${exe}`,
        `Exec=${desktopExecArg(exe)} %F`,
        'Icon=duckvert',
        'Terminal=false',
        'StartupWMClass=Duckvert',
        'Categories=Utility;',
        'Keywords=convert;compress;image;video;audio;pdf;document;',
        `MimeType=${readableMimeTypes().join(';')};`,
        '',
      ].join('\n'),
    );

    // A command for the terminal too, unless ~/.local/bin already has something else there.
    let taken = true;
    try {
      lstatSync(link);
    } catch {
      taken = false;
    }
    if (existsSync(dirname(link)) && !taken) symlinkSync(exe, link);
  }

  refresh('update-desktop-database', ['-q', join(data, 'applications')]);
  refresh('gtk-update-icon-cache', ['-q', '-t', '-f', hicolor]);
  refresh('kbuildsycoca6', ['--noincremental']);
  refresh('kbuildsycoca5', ['--noincremental']);
  console.log(
    uninstall
      ? 'Duckvert was removed from this user account.'
      : `Duckvert is installed in ${appDir} and listed in the app menu. A running Duckvert keeps the old version until it is restarted.`,
  );
}

function mac() {
  const target = join(home, 'Applications', 'Duckvert.app');
  if (uninstall) {
    // The Quick Action this copy wrote on first start; another copy's is left alone.
    const action = workflowPath(home);
    try {
      if (readFileSync(join(action, 'Contents', 'document.wflow'), 'utf8').includes(target))
        rmSync(action, { recursive: true, force: true });
    } catch {}
    rmSync(target, { recursive: true, force: true });
    console.log('Duckvert was removed from ~/Applications.');
    return;
  }
  if (packageFirst) electronBuilder(['--dir']);
  const built = ['mac-arm64', 'mac', 'mac-universal']
    .map((d) => join(ROOT, 'dist', d, 'Duckvert.app'))
    .find((p) => existsSync(p));
  if (!built)
    throw new Error('No Duckvert.app in dist/; run "npm run app:install", which builds it first.');
  swapIn(built, target);
  refresh('/usr/bin/mdimport', [target]);
  refresh(
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', target],
  );
  console.log(`Duckvert is installed in ${target}. Open it from Launchpad or Spotlight.`);
}

function windows() {
  const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const appDir = join(local, 'Programs', 'duckvert');
  const uninstaller = join(appDir, 'Uninstall Duckvert.exe');
  if (uninstall) {
    if (!existsSync(uninstaller)) {
      console.log('Duckvert is not installed for this user.');
      return;
    }
    // The uninstaller also removes the right-click registry key (resources/build/installer.nsh).
    const r = spawnSync(uninstaller, ['/S', `_?=${appDir}`], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`The uninstaller failed (exit ${r.status}).`);
    rmSync(appDir, { recursive: true, force: true });
    console.log('Duckvert was removed from this user account.');
    return;
  }
  if (packageFirst) electronBuilder(['--win', 'nsis']);
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const installer = join(ROOT, 'dist', `Duckvert-${version}-x64.exe`);
  if (!existsSync(installer))
    throw new Error(`${installer} is missing; run "npm run app:install", which builds it first.`);
  // Per-user and silent; the installer closes a running Duckvert before replacing it.
  const r = spawnSync(installer, ['/S'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`The installer failed (exit ${r.status}).`);
  console.log(`Duckvert is installed in ${appDir} and listed in the Start menu.`);
}

if (process.platform === 'linux') await linux();
else if (process.platform === 'darwin') mac();
else if (process.platform === 'win32') windows();
else {
  console.error(`app:install does not support ${process.platform}.`);
  process.exit(1);
}
