import { readdirSync } from 'node:fs';

/** Locator settings that see no system install, only the private copy. */
export function candidatesNone() {
  return {
    platform: 'linux' as NodeJS.Platform,
    env: { PATH: '' },
    home: '/nonexistent',
    listDir: (d: string) => {
      try {
        return d === '/opt' ? [] : readdirSync(d);
      } catch {
        return [];
      }
    },
  };
}
