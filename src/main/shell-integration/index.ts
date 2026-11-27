// Chooses the integration for this platform and keeps it in line with the setting: installed
// at start when on (again whenever it no longer matches this executable), removed when off.
import type { IntegrationStatus } from '../../shared/ipc.ts';
import { createLinuxIntegration } from './linux.ts';
import { createMacIntegration } from './macos.ts';
import type { ShellIntegration } from './types.ts';
import { createWindowsIntegration } from './windows.ts';

export type { ShellIntegration } from './types.ts';

export interface PlatformEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  execPath: string;
}

export function createShellIntegration(o: PlatformEnv): ShellIntegration | null {
  if (o.platform === 'win32') return createWindowsIntegration(o);
  if (o.platform === 'darwin') return createMacIntegration(o);
  if (o.platform === 'linux') return createLinuxIntegration(o);
  return null;
}

const UNSUPPORTED: IntegrationStatus = {
  supported: false,
  enabled: false,
  detail: 'The right-click entry is added by the installed app, not by a development build.',
};

/** Glue between the setting and the platform integration; never throws. */
export function createIntegrationService(o: {
  integration: ShellIntegration | null;
  enabled(): boolean;
  setEnabled(enabled: boolean): Promise<void>;
  log?(message: string, data?: unknown): void;
}) {
  let lastError: string | null = null;
  const report = async (): Promise<IntegrationStatus> => {
    if (!o.integration) return UNSUPPORTED;
    try {
      const s = await o.integration.status();
      return lastError ? { ...s, detail: `${s.detail} ${lastError}`.trim() } : s;
    } catch (err) {
      return { supported: true, enabled: false, detail: `Could not check: ${String(err)}` };
    }
  };
  const apply = async (on: boolean): Promise<void> => {
    if (!o.integration) return;
    lastError = null;
    try {
      if (on) {
        if (!(await o.integration.status()).enabled) await o.integration.install();
      } else await o.integration.uninstall();
    } catch (err) {
      lastError = `${on ? 'Adding' : 'Removing'} the entry failed: ${err instanceof Error ? err.message : String(err)}`;
      o.log?.('shell integration failed', err);
    }
  };
  return {
    status: report,
    /** At start: bring the system in line with the setting (U-SHL-11, U-SHL-12). */
    async sync(): Promise<void> {
      await apply(o.enabled());
    },
    async set(enabled: boolean): Promise<IntegrationStatus> {
      await o.setEnabled(enabled);
      await apply(enabled);
      return report();
    },
  };
}
