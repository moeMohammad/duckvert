// Linux: "Open With" comes from the desktop file the package installs (fileAssociations). The
// direct entry is a Dolphin service menu, a Nautilus script and a Nemo action, each written
// only when that file manager's data folder exists, under $XDG_DATA_HOME (~/.local/share).
import { existsSync } from 'node:fs';
// path.posix for the paths written: they are Linux paths on every OS the unit tests run on.
import { isAbsolute, posix } from 'node:path';
import { ENTRY_LABEL, readableExtensions, readableMimeTypes } from './catalogue.ts';
import { artefactsCurrent, removeArtefacts, writeArtefacts } from './files.ts';
import type { Artefact, ShellIntegration } from './types.ts';

export interface LinuxEnv {
  env: Record<string, string | undefined>;
  home: string;
  execPath: string;
  exists?(path: string): boolean;
}

export function dataHome(env: Record<string, string | undefined>, home: string): string {
  const x = env.XDG_DATA_HOME;
  // The host's rule: on Linux, the same as "starts with /"; elsewhere, lets tests use a temp dir.
  return x && isAbsolute(x) ? x : posix.join(home, '.local', 'share');
}

/** The AppImage itself, not the copy mounted under /tmp that is running. */
export function linuxExecutable(env: Record<string, string | undefined>, execPath: string): string {
  return env.APPIMAGE && env.APPIMAGE !== '' ? env.APPIMAGE : execPath;
}

/**
 * One argument of a desktop-entry Exec key: quoted, with `"`, `` ` ``, `$` and `\` escaped
 * by a backslash, then backslashes doubled again for the string escape rule, and `%` doubled
 * (Desktop Entry Specification, "The Exec key").
 */
export function desktopExecArg(arg: string): string {
  const quoted = `"${arg.replace(/(["`$\\])/g, '\\$1')}"`;
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}

/** POSIX shell single quotes: the only character needing care is the quote itself. */
export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function linuxPaths(data: string) {
  return {
    dolphin: posix.join(data, 'kio', 'servicemenus', 'duckvert.desktop'),
    dolphinKf5: posix.join(data, 'kservices5', 'ServiceMenus', 'duckvert.desktop'),
    nautilus: posix.join(data, 'nautilus', 'scripts', ENTRY_LABEL),
    nemo: posix.join(data, 'nemo', 'actions', 'duckvert.nemo_action'),
  };
}

function dolphinDesktop(exec: string, kf5: boolean): string {
  return [
    '[Desktop Entry]',
    'Type=Service',
    ...(kf5 ? ['X-KDE-ServiceTypes=KonqPopupMenu/Plugin'] : []),
    `MimeType=${readableMimeTypes().join(';')};`,
    'Actions=convertWithDuckvert',
    'X-KDE-Priority=TopLevel',
    '',
    '[Desktop Action convertWithDuckvert]',
    `Name=${ENTRY_LABEL}`,
    'Icon=duckvert',
    `Exec=${exec}`,
    '',
  ].join('\n');
}

export function linuxArtefacts(o: {
  exe: string;
  data: string;
  exists(path: string): boolean;
}): Artefact[] {
  const p = linuxPaths(o.data);
  const exec = `${desktopExecArg(o.exe)} %F`;
  const out: Artefact[] = [];
  const hasDolphin = o.exists(posix.join(o.data, 'dolphin'));
  const hasKio = o.exists(posix.join(o.data, 'kio'));
  const hasKservices5 = o.exists(posix.join(o.data, 'kservices5'));
  // Dolphin (KDE 6) reads <data>/kio/servicemenus; KDE Frameworks 5 reads <data>/kservices5/ServiceMenus.
  if (hasDolphin || hasKio) {
    out.push({ path: p.dolphin, mode: 0o755, content: dolphinDesktop(exec, false) });
  }
  if (hasKservices5 || (hasDolphin && !hasKio)) {
    out.push({ path: p.dolphinKf5, mode: 0o755, content: dolphinDesktop(exec, true) });
  }
  if (o.exists(posix.join(o.data, 'nautilus'))) {
    out.push({
      path: p.nautilus,
      mode: 0o755,
      content: [
        '#!/bin/sh',
        '# Written by Duckvert; removed when its right-click entry is turned off.',
        '# Nautilus passes the selection one path per line.',
        'set -f',
        "IFS='",
        "'",
        `exec ${shellQuote(o.exe)} $NAUTILUS_SCRIPT_SELECTED_FILE_PATHS`,
        '',
      ].join('\n'),
    });
  }
  if (o.exists(posix.join(o.data, 'nemo'))) {
    out.push({
      path: p.nemo,
      mode: 0o644,
      content: [
        '[Nemo Action]',
        `Name=${ENTRY_LABEL}`,
        'Comment=Open the selected files in Duckvert',
        `Exec=${exec}`,
        'Icon-Name=duckvert',
        'Selection=notnone',
        `Extensions=${readableExtensions().join(';')};`,
        '',
      ].join('\n'),
    });
  }
  return out;
}

function fileManagerCount(list: Artefact[], data: string): number {
  const p = linuxPaths(data);
  const managers = new Set<string>();
  for (const a of list) {
    if (a.path === p.dolphin || a.path === p.dolphinKf5) managers.add('dolphin');
    else if (a.path === p.nautilus) managers.add('nautilus');
    else if (a.path === p.nemo) managers.add('nemo');
  }
  return managers.size;
}

export function createLinuxIntegration(o: LinuxEnv): ShellIntegration {
  const exists = o.exists ?? existsSync;
  const data = dataHome(o.env, o.home);
  const exe = linuxExecutable(o.env, o.execPath);
  const artefacts = () => linuxArtefacts({ exe, data, exists });
  return {
    async status() {
      const list = artefacts();
      if (list.length === 0)
        return {
          supported: true,
          enabled: false,
          detail:
            'No Dolphin, Nautilus or Nemo settings were found. "Open With" still lists Duckvert.',
        };
      const enabled = await artefactsCurrent(list);
      const count = fileManagerCount(list, data);
      return {
        supported: true,
        enabled,
        detail: enabled
          ? `Installed for ${count === 1 ? 'one file manager' : `${count} file managers`}.`
          : 'Not installed.',
      };
    },
    async install() {
      await writeArtefacts(artefacts());
    },
    async uninstall() {
      await removeArtefacts(Object.values(linuxPaths(data)));
    },
  };
}
