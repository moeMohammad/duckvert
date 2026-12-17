// macOS: a Finder Quick Action (an Automator service) in ~/Library/Services that runs
// `open -a <Duckvert.app> <files>`. "Open With" comes from the app's document types.
// path.posix: these are macOS paths, and building them the same way on every OS lets the unit
// tests run on Windows too.
import { posix } from 'node:path';
import { ENTRY_LABEL } from './catalogue.ts';
import { artefactsCurrent, removeArtefacts, writeArtefacts } from './files.ts';
import type { Artefact, ShellIntegration } from './types.ts';

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Duckvert.app from …/Duckvert.app/Contents/MacOS/Duckvert. */
export function appBundle(execPath: string): string {
  return posix.dirname(posix.dirname(posix.dirname(execPath)));
}

export function workflowPath(home: string): string {
  return posix.join(home, 'Library', 'Services', `${ENTRY_LABEL}.workflow`);
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const PLIST_HEAD =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n';

export function infoPlist(): string {
  return `${PLIST_HEAD}<dict>
	<key>NSServices</key>
	<array>
		<dict>
			<key>NSMenuItem</key>
			<dict>
				<key>default</key>
				<string>${xmlEscape(ENTRY_LABEL)}</string>
			</dict>
			<key>NSMessage</key>
			<string>runWorkflowAsService</string>
			<key>NSRequiredContext</key>
			<dict>
				<key>NSApplicationIdentifier</key>
				<string>com.apple.finder</string>
			</dict>
			<key>NSSendFileTypes</key>
			<array>
				<string>public.item</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
`;
}

/** The Automator document: one "Run Shell Script" action with the files as arguments. */
export function documentWflow(app: string): string {
  const command = `open -a ${shellQuote(app)} "$@"`;
  return `${PLIST_HEAD}<dict>
	<key>AMApplicationBuild</key>
	<string>523</string>
	<key>AMApplicationVersion</key>
	<string>2.10</string>
	<key>AMDocumentVersion</key>
	<string>2</string>
	<key>actions</key>
	<array>
		<dict>
			<key>action</key>
			<dict>
				<key>AMAccepts</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Optional</key>
					<true/>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.path</string>
					</array>
				</dict>
				<key>AMActionVersion</key>
				<string>2.0.3</string>
				<key>AMApplication</key>
				<array>
					<string>Automator</string>
				</array>
				<key>AMProvides</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>ActionBundlePath</key>
				<string>/System/Library/Automator/Run Shell Script.action</string>
				<key>ActionName</key>
				<string>Run Shell Script</string>
				<key>ActionParameters</key>
				<dict>
					<key>COMMAND_STRING</key>
					<string>${xmlEscape(command)}</string>
					<key>CheckedForUserDefaultShell</key>
					<true/>
					<key>inputMethod</key>
					<integer>1</integer>
					<key>shell</key>
					<string>/bin/sh</string>
					<key>source</key>
					<string></string>
				</dict>
				<key>BundleIdentifier</key>
				<string>com.apple.RunShellScript</string>
				<key>CFBundleVersion</key>
				<string>2.0.3</string>
				<key>Class Name</key>
				<string>RunShellScriptAction</string>
				<key>InputUUID</key>
				<string>1B1D4B0E-6A0B-4C2B-9D27-5D7A7A2C0001</string>
				<key>OutputUUID</key>
				<string>1B1D4B0E-6A0B-4C2B-9D27-5D7A7A2C0002</string>
				<key>UUID</key>
				<string>1B1D4B0E-6A0B-4C2B-9D27-5D7A7A2C0003</string>
			</dict>
			<key>isViewVisible</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>connectors</key>
	<dict/>
	<key>workflowMetaData</key>
	<dict>
		<key>serviceInputTypeIdentifier</key>
		<string>com.apple.Automator.fileSystemObject</string>
		<key>serviceOutputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>serviceProcessesInput</key>
		<integer>0</integer>
		<key>workflowTypeIdentifier</key>
		<string>com.apple.Automator.servicesMenu</string>
	</dict>
</dict>
</plist>
`;
}

export function macArtefacts(home: string, execPath: string): Artefact[] {
  const root = workflowPath(home);
  return [
    { path: posix.join(root, 'Contents', 'Info.plist'), content: infoPlist(), mode: 0o644 },
    {
      path: posix.join(root, 'Contents', 'document.wflow'),
      content: documentWflow(appBundle(execPath)),
      mode: 0o644,
    },
  ];
}

export function createMacIntegration(o: { home: string; execPath: string }): ShellIntegration {
  const artefacts = () => macArtefacts(o.home, o.execPath);
  return {
    async status() {
      const enabled = await artefactsCurrent(artefacts());
      return {
        supported: true,
        enabled,
        detail: enabled ? 'In Finder under Quick Actions (right-click a file).' : 'Not installed.',
      };
    },
    async install() {
      await writeArtefacts(artefacts());
    },
    async uninstall() {
      await removeArtefacts([workflowPath(o.home)]);
    },
  };
}
