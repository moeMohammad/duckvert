// Installs the app built by `electron-builder --dir` for the current user, so it shows in the
// app launcher and menus like any installed program. `npm run app:install` builds and then runs
// this; `npm run app:uninstall` (this script with --uninstall) takes it out again.
//
// Linux: the app goes to ~/.local/opt/duckvert, with a desktop entry and icons under
// $XDG_DATA_HOME (~/.local/share). macOS: Duckvert.app goes to ~/Applications. Windows has no
// per-user copy here; run the installer from `npm run dist`.
//
// Only files this script writes are replaced or removed. Updating swaps the new copy in with a
// rename, so a running Duckvert keeps working until it is restarted.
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
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readableMimeTypes } from '../src/main/shell-integration/catalogue.ts';
import { dataHome, desktopExecArg, linuxPaths } from '../src/main/shell-integration/linux.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const uninstall = process.argv.includes('--uninstall');
const home = homedir();

/** Replace `target` with a copy of `source`: copy beside it, then swap by renaming. */
function swapIn(source, target) {
  const fresh = `${target}.new`;
  const old = `${target}.old`;
  rmSync(fresh, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, fresh, { recursive: true, verbatimSymlinks: true });
  if (existsSync(target)) renameSync(target, old);
  renameSync(fresh, target);
  rmSync(old, { recursive: true, force: true });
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
    rmSync(target, { recursive: true, force: true });
    console.log('Duckvert was removed from ~/Applications.');
    return;
  }
  const built = ['mac-arm64', 'mac', 'mac-universal']
    .map((d) => join(ROOT, 'dist', d, 'Duckvert.app'))
    .find((p) => existsSync(p));
  if (!built)
    throw new Error('No Duckvert.app in dist/; run "npm run app:install", which builds it first.');
  swapIn(built, target);
  console.log(`Duckvert is installed in ${target}. Open it from Launchpad or Spotlight.`);
}

if (process.platform === 'linux') await linux();
else if (process.platform === 'darwin') mac();
else {
  console.error('On Windows, run "npm run dist" and start the installer in dist/.');
  process.exit(1);
}
