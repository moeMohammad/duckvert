import type { IntegrationStatus } from '../../shared/ipc.ts';

export interface ShellIntegration {
  status(): Promise<IntegrationStatus>;
  install(): Promise<void>;
  uninstall(): Promise<void>;
}

/** A file the integration writes, with its full content, so status can compare byte for byte. */
export interface Artefact {
  path: string;
  content: string;
  /** Unix permission bits (Linux scripts and service menus must be executable). */
  mode: number;
}
