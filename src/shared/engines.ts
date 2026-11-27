// Engine state shown in the UI and carried by engines:* IPC.
export type InstallPhase = 'download' | 'verify' | 'extract' | 'test';

export interface InstallProgress {
  phase: InstallPhase;
  /** null = indeterminate */
  fraction: number | null;
}

export interface DownloadInfo {
  version: string;
  size: number;
  host: string;
}

export interface LibreOfficeStatus {
  state: 'found' | 'missing' | 'installing';
  path: string | null;
  version: string | null;
  source: 'custom' | 'private' | 'system' | 'test' | null;
  privateInstalled: boolean;
  download: DownloadInfo | null;
}

export interface EngineStatus {
  ffmpeg: { path: string; version: string | null };
  libreoffice: LibreOfficeStatus;
}

export type EngineEvent =
  | { type: 'needed'; download: DownloadInfo | null }
  | { type: 'install-progress'; progress: InstallProgress }
  | { type: 'installed'; status: EngineStatus }
  | { type: 'install-failed'; reason: string; message: string };
