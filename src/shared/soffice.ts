// soffice argument lists and the profile URL (pure, used by main and the office runner). The
// private profile is mandatory: without it a LibreOffice the user has open swallows the request.
// LibreOffice's -env:UserInstallation takes a file:// URL. Built here per platform so Windows
// drive letters, backslashes, spaces and non-ASCII names come out right on any host.
export function fileUrl(path: string, platform: string): string {
  const encode = (segment: string) => encodeURIComponent(segment).replace(/%3A/gi, ':');
  if (platform === 'win32') {
    const p = path.replace(/\\/g, '/');
    if (p.startsWith('//')) {
      const [host = '', ...rest] = p.slice(2).split('/');
      return `file://${host}/${rest.map(encode).join('/')}`;
    }
    const parts = p.split('/');
    const drive = parts.shift() ?? '';
    return `file:///${drive}/${parts.map(encode).join('/')}`;
  }
  return `file://${path.split('/').map(encode).join('/')}`;
}

export function sofficeConvertArgs(o: {
  profileDir: string;
  filter: string;
  outDir: string;
  input: string;
  inFilter?: string;
  platform: string;
}): string[] {
  const args = [
    '--headless',
    '--norestore',
    '--nolockcheck',
    '--nodefault',
    '--nofirststartwizard',
    `-env:UserInstallation=${fileUrl(o.profileDir, o.platform)}`,
  ];
  if (o.inFilter) args.push(`--infilter=${o.inFilter}`);
  args.push('--convert-to', o.filter, '--outdir', o.outDir, o.input);
  return args;
}

export function sofficeVersionArgs(): string[] {
  return ['--version'];
}

/** "LibreOffice 26.8.3.1 680(Build:1)" → "26.8.3.1" */
export function parseVersion(stdout: string): string | null {
  return /LibreOffice(?:Dev)?\s+(\d+(?:\.\d+){1,3})/.exec(stdout)?.[1] ?? null;
}
