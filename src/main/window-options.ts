// Main window settings. Kept as plain data so the security checklist can be asserted by a test.
import type { BrowserWindowConstructorOptions } from 'electron';

export const MAIN_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: false,
} as const;

export function mainWindowOptions(preload: string): BrowserWindowConstructorOptions {
  return {
    width: 1100,
    height: 720,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Duckvert',
    autoHideMenuBar: true,
    webPreferences: { ...MAIN_WEB_PREFERENCES, preload },
  };
}

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'";
