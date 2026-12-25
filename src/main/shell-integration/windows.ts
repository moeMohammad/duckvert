// Windows: a per-user verb on every file type (HKCU\Software\Classes\*\shell\Duckvert), shown
// only for readable extensions through AppliesTo. Written with reg.exe and argument arrays.
// Explorer starts one process per selected file; single-instance intake batches them.
import { run } from '../../converters/lib/spawn.ts';
import { parseRegQuery, regExe } from '../engines/libreoffice/platform-win.ts';
import { ENTRY_LABEL, readableExtensions } from './catalogue.ts';
import type { ShellIntegration } from './types.ts';

export const VERB_KEY = 'HKCU\\Software\\Classes\\*\\shell\\Duckvert';

export function appliesTo(extensions: readonly string[] = readableExtensions()): string {
  return extensions.map((e) => `System.FileExtension:=.${e}`).join(' OR ');
}

/** The verb's command: the executable and the file, each quoted. */
export function commandValue(exe: string): string {
  return `"${exe}" "%1"`;
}

/** One reg.exe argument list per value written, in order. */
export function installArgs(exe: string): string[][] {
  return [
    ['add', VERB_KEY, '/ve', '/t', 'REG_SZ', '/d', ENTRY_LABEL, '/f'],
    ['add', VERB_KEY, '/v', 'Icon', '/t', 'REG_SZ', '/d', `"${exe}",0`, '/f'],
    ['add', VERB_KEY, '/v', 'MultiSelectModel', '/t', 'REG_SZ', '/d', 'Player', '/f'],
    ['add', VERB_KEY, '/v', 'AppliesTo', '/t', 'REG_SZ', '/d', appliesTo(), '/f'],
    ['add', `${VERB_KEY}\\command`, '/ve', '/t', 'REG_SZ', '/d', commandValue(exe), '/f'],
  ];
}

export function uninstallArgs(): string[] {
  return ['delete', VERB_KEY, '/f'];
}

export function statusArgs(): string[] {
  return ['query', `${VERB_KEY}\\command`, '/ve'];
}

export interface WindowsEnv {
  env: Record<string, string | undefined>;
  execPath: string;
  reg?(args: string[]): Promise<{ code: number; stdout: string }>;
}

export function createWindowsIntegration(o: WindowsEnv): ShellIntegration {
  const reg =
    o.reg ??
    (async (args: string[]) => {
      const r = await run(regExe(o.env), args, {
        captureStdout: true,
        timeoutMs: 10_000,
        allowExitCodes: [0, 1],
      });
      return { code: r.code ?? 1, stdout: r.stdout };
    });
  return {
    async status() {
      const r = await reg(statusArgs()).catch(() => ({ code: 1, stdout: '' }));
      const value = r.code === 0 ? parseRegQuery(r.stdout) : null;
      const enabled = value === commandValue(o.execPath);
      return {
        supported: true,
        enabled,
        detail: enabled
          ? 'In the right-click menu of Explorer (under "Show more options" on Windows 11).'
          : value
            ? 'The right-click entry points at another copy of Duckvert.'
            : 'Not installed.',
      };
    },
    async install() {
      for (const args of installArgs(o.execPath)) {
        const r = await reg(args);
        if (r.code !== 0) throw new Error(`reg.exe ${args[0]} failed (${r.code}).`);
      }
    },
    async uninstall() {
      // Exit code 1 means the key was not there: nothing to remove.
      await reg(uninstallArgs()).catch(() => undefined);
    },
  };
}
