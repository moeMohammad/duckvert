# Implementation Details

The contracts, layout and algorithms to build against. Read [ARCHITECTURE.md](ARCHITECTURE.md)
first for the reasons behind them. Section 22 lists the points that were designed from
documentation and memory and must be confirmed by running them.

## 1. Toolchain and dependencies

**Policy: a third-party package is used only where it is truly needed.** A package is
justified only when all of these hold:

1. The platform cannot do it: not Node.js, not Electron/Chromium, not an engine the app
   already ships (ffmpeg, LibreOffice).
2. Writing it in-house would be large or risky: a codec, a file-format parser with a long
   specification, or security-sensitive code.
3. It is maintained, permissively licensed, and brings few transitive dependencies.

Convenience is not a reason. Adding, replacing or upgrading a major version of any
dependency needs the user's approval first, and a row in the tables below.

Versions current on 2026-11-27. Pin exact versions in `package.json` at scaffold time.

### Shipped in the app (8 packages, plus sharp's WebAssembly build on Linux)

| Package | Major | Use | Why it cannot be in-house |
|---|---|---|---|
| `react`, `react-dom` | 19 | UI rendering | A hand-rolled UI layer for a queue with live updates would be a framework of its own |
| `sharp` | 0.35 | Raster images | Native image codecs (JPEG, PNG, WebP, AVIF, TIFF) |
| `@cantoo/pdf-lib` | 2 | Build, merge, split, rewrite PDFs | The PDF object model and writer; maintained fork (the original `pdf-lib` stopped in 2022) |
| `@hyzyla/pdfium` | 3 | Render PDF pages, extract text | A PDF rasteriser |
| `markdown-it` | 15 | Markdown → HTML | CommonMark has hundreds of edge cases |
| `yaml` | 2 | YAML | The YAML specification is large and full of traps |
| `fast-xml-parser` | 5 | XML | Entities, CDATA, namespaces and encodings are easy to get wrong |
| `@img/sharp-wasm32` (in `optionalDependencies`) | 0.35 | sharp's WebAssembly build, which the Linux app uses instead of the native one (section 22, M1) | Part of sharp. sharp 0.35 dropped it from its own dependencies, so it is listed to stay installed; newer npm (11.19 on the CI runners) left it out of `npm ci` when it was only a leftover lock-file entry. Shipped only on Linux; approved 2026-11-28, listed 2026-12-17 |

### Build and test tools (not shipped)

| Package | Major | Use |
|---|---|---|
| `electron` | 45 | The shell |
| `electron-vite` (with `vite` 8) | 6 | Build main, preload, worker and renderer |
| `electron-builder` | 26 | Installers; also flips the Electron fuses through its `electronFuses` setting |
| `typescript` (strict) | 7 | Language and type checking |
| `@biomejs/biome` | 2 | Lint and format, one tool |
| `@playwright/test` | 1 | End-to-end tests against the real app |
| `@types/node`, `@types/react`, `@types/react-dom` | — | Types only. `@types/node` is pinned to 24.x to match Node 24 and Electron 45's bundled Node |

Runtime: Node.js 24. Package manager: **npm**.

The build dependency tree overrides `tar` to 8.1.9 and, under `app-builder-lib`, overrides
`semver` to 7.8.6, `minimatch` to 11.0.13, `@electron/asar` to 4.3.4, and `@electron/universal`
to 3.0.6 to address security advisories (while pinning `filelist`'s `minimatch` to 5.1.9 and
`rimraf`'s `glob`'s `minimatch` to 3.1.5 so legacy callers keep their expected major versions).
`app-builder-lib`'s `tar.create`/`tar.extract({ file })`, `Minimatch`, and dynamic-imported
`@electron/asar`/`@electron/universal` calls are API-compatible with these versions (`node-gyp`
12.4.0's unused streaming `tar.extract` path is not, and Duckvert compiles no native addons from
source). These overrides cross upstream version constraints; recheck packaging on all supported
platforms when changing them or `electron-builder`.

Pinned versions: react and react-dom 19.3.1, sharp 0.35.5, @cantoo/pdf-lib 2.11.1,
@hyzyla/pdfium 3.0.0, markdown-it 15.0.3, yaml 2.9.1, fast-xml-parser 5.12.1, @img/sharp-wasm32 0.35.5; electron 45.5.0,
electron-vite 6.0.0, vite 8.4.0, electron-builder 26.18.1, typescript 7.0.2, @biomejs/biome 2.6.9,
@playwright/test 1.65.1, @types/node 24.19.4, @types/react 19.3.3, @types/react-dom 19.3.0.

Notes from scaffolding:

- `@cantoo/pdf-lib` brings `tslib`, `culori`, `fflate` and `node-html-better-parser` with it.
- Electron 45 no longer downloads its binary in its own install script, so `postinstall` runs
  `node node_modules/electron/install.js` before fetching ffmpeg.

### Written in-house instead of a package

| Need | Package avoided | What to use |
|---|---|---|
| Styling and components | Tailwind, shadcn/ui, Radix | Plain CSS with custom properties and nesting; native `<dialog>`, `<select>`, `<details>`, `<progress>` and the Popover API |
| Icons | lucide | About 15 inline SVGs in `renderer/src/components/icons.tsx` |
| UI state | zustand | A small store on React's `useSyncExternalStore` (`renderer/src/lib/store.ts`) |
| Payload and settings validation | zod | Hand-written guard functions in `src/shared/validate.ts` |
| Logging | electron-log | A small append-to-file logger with size rotation (`src/main/log.ts`) |
| Format detection | file-type | A signature table for the catalogue's formats (`src/main/inspect.ts`) |
| CSV and TSV | papaparse | An RFC 4180 parser and writer (`src/converters/data/csv.ts`) |
| ZIP | jszip, yauzl, archiver | A reader and writer on `node:zlib` (`src/converters/lib/zip.ts`) |
| XLSX | exceljs, SheetJS | A values-only reader and writer on the ZIP module and `fast-xml-parser` (`src/converters/data/xlsx.ts`); specified in XLSX-LIBRARY.md |
| HEIC input | heic-decode | ffmpeg decodes it to PNG, like BMP and ICO |
| Unit and integration tests | vitest | Node's built-in `node:test` and `node:assert` |
| JSX and hot reload | `@vitejs/plugin-react` | Vite's built-in JSX transform; a UI change reloads the window |
| Job queue, process-tree kill, settings store | p-queue, tree-kill, electron-store | Local modules |
| `ar` reader, ICO writer, list virtualisation, drag-to-reorder | — | Local modules; reorder uses native HTML drag and drop |

Because tests run directly under Node's TypeScript support, every `.ts` file under `src`
(not only `src/shared` and `src/converters`: main and renderer logic are unit-tested too) uses
only erasable TypeScript syntax (no `enum`, no parameter properties, no path aliases) and
writes relative imports with the `.ts` extension. `tsconfig.base.json` sets
`erasableSyntaxOnly` and `allowImportingTsExtensions`; policy test P-TS-01 checks it. `.tsx`
files are only bundled and may contain React components only.

## 2. Repository layout

```
duckvert/
├─ AGENTS.md  CLAUDE.md  README.md  SECURITY.md  SPEC.md
├─ .gitattributes          LF line endings on every OS; binary fixtures marked binary
├─ docs/                     ARCHITECTURE, IMPLEMENTATION, CONVERSIONS, XLSX-LIBRARY, TESTING, ROADMAP
├─ package.json  electron.vite.config.ts  electron-builder.yml  tsconfig*.json  biome.json
├─ engines.lock.json         pinned ffmpeg and LibreOffice downloads (url, sha256, size)
├─ scripts/
│  ├─ fetch-engines.mjs      download ffmpeg/ffprobe for the build platform into resources/bin
│  ├─ update-engine-lock.mjs refresh versions and hashes in engines.lock.json
│  └─ make-fixtures.mjs      generate test fixtures
├─ resources/
│  ├─ icons/
│  └─ bin/<platform>-<arch>/ ffmpeg, ffprobe (git-ignored, fetched)
├─ src/
│  ├─ shared/                types and pure logic; no Node or Electron imports
│  │  ├─ formats.ts          format catalogue
│  │  ├─ options.ts          OptionField, validateOptions
│  │  ├─ jobs.ts             JobSpec, Job, JobEvent, error codes
│  │  ├─ ipc.ts              channel map
│  │  ├─ settings.ts         settings schema and defaults
│  │  └─ naming.ts           output names and collision suffixes
│  ├─ converters/
│  │  ├─ types.ts            ConverterDescriptor, ConverterRunner, RunRequest, RunContext
│  │  ├─ descriptors.ts      all descriptors (imported by main and renderer)
│  │  ├─ runners.ts          all runners, each loaded by its first job (imported by the worker only)
│  │  ├─ lib/                spawn, ffmpeg args and progress, size-target, ico, bridge, zip, text, html, pdf
│  │  └─ <id>/               descriptor.ts, run.ts, *.test.ts — one folder per converter
│  ├─ main/
│  │  ├─ index.ts            lifecycle, single-instance lock, window
│  │  ├─ ipc.ts              handler registration and payload validation
│  │  ├─ intake.ts           argv, second-instance, open-file → file list
│  │  ├─ inspect.ts          format detection, folder expansion
│  │  ├─ registry.ts         route → descriptor lookup
│  │  ├─ queue/              queue.ts, worker-pool.ts, staging.ts, commit.ts
│  │  ├─ engines/            ffmpeg.ts, libreoffice/{locate,install,lock,platform-*}.ts
│  │  ├─ host/              print-to-pdf.ts, print-window.ts, print-call.ts, pdf-preview.ts
│  │  ├─ shell-integration/  index.ts, windows.ts, macos.ts, linux.ts
│  │  ├─ update/             release.ts, updater.ts, platform-update.ts, service.ts (section 23)
│  │  └─ settings-store.ts
│  ├─ worker/index.ts        utilityProcess entry: message loop around runners
│  ├─ preload/index.ts
│  └─ renderer/
│     ├─ index.html
│     └─ src/                app.tsx, screens/, components/, stores/, lib/
└─ tests/
   ├─ helpers/               temp folders, probes, fake engine, local HTTP server
   ├─ fixtures/              generated, a few KB each
   ├─ policy/                dependency, import and security rules
   ├─ integration/           one spec per converter, runs real engines
   ├─ slow/                  real downloads, large files, soak runs
   └─ e2e/                   Playwright
```

Import rules, enforced by a lint rule or a test (P-IMP-01…03):

| Folder | May import |
|---|---|
| `src/shared` | nothing from the project, no Node, no Electron |
| `src/converters/*/descriptor.ts`, `descriptors.ts` | `shared` only |
| `src/converters/*/run.ts`, `lib`, `runners.ts` | `shared`, Node, conversion libraries; no Electron |
| `src/worker` | `converters`, `shared`, `process.parentPort` |
| `src/main` | `shared`, `converters/descriptors`, `converters/lib/spawn.ts`, Electron, Node; never `runners.ts`, `run.ts` or other `converters/lib` files |
| `src/renderer` | `shared`, `converters/descriptors`; no Node, no Electron |

Main starts processes too (LibreOffice `--version`, `msiexec`, `hdiutil`, `reg.exe`). Hard
rule 2 says every process goes through `spawn.ts`, so main imports that one file; it is pure
Node and loads no conversion library.

## 3. npm scripts

| Script | Does |
|---|---|
| `npm run dev` | Start the app with hot reload |
| `npm run typecheck` | `tsc --noEmit` for all projects |
| `npm run lint` / `lint:fix` | Biome check / write |
| `npm test` | Unit tests (`node --test`) |
| `npm run test:integration` | Converter tests against real engines |
| `npm run test:integration:wasm` | The integration tests that use sharp (images, PDF, Compress, the pipeline, hardening, and the generated routes of the converters in `tests/helpers/sharp-converters.ts`) with sharp forced onto its WebAssembly build, as the app runs it on Linux. Video, audio, Office and data routes do not touch sharp and run only in `test:integration` |
| `npm run test:e2e` | Build, then Playwright |
| `npm run test:slow` | Real LibreOffice download, large files, soak (nightly and before release) |
| `npm run test:packaged` | Packaged-app tests (K-…) against `dist/<platform>-unpacked`; skipped with a reason when nothing is packaged |
| `npm run test:e2e:packaged` | Builds a test package in `dist/e2e` that differs from the release build only in leaving the inspector fuse on, and runs the Playwright tests that need a packaged app (K-02) |
| `npm run fixtures` | Generate the test fixtures into `tests/fixtures/generated/` (git-ignored) |
| `npm run engines:fetch` | Fetch ffmpeg and ffprobe for this platform |
| `npm run build` | Production bundles into `out/`, then `scripts/licenses.mjs` writes `out/licenses.txt`, then on Linux `scripts/stage-sharp-wasm.mjs` copies `@img/sharp-wasm32` and its dependencies (found by Node's resolution, since npm versions place them differently) into `out/sharp-wasm/<name>`. `app:install` runs it after every change (see AGENTS.md) |
| `npm run dist` | Installer for the current platform into `dist/` |
| `npm run app:install` | `npm run build`, then `scripts/install-local.mjs` packages (electron-builder run through `node` and its `cli.js`, no shell) and installs for the current user. Linux: `--dir`, copy to `~/.local/opt/duckvert`, a desktop entry (`$XDG_DATA_HOME/applications/duckvert.desktop`, Exec with `%F`, the readable MIME types from the shell-integration catalogue), hicolor icons, a `~/.local/bin/duckvert` link if that folder exists and the name is free. macOS: `--dir`, copy `Duckvert.app` to `~/Applications`, then refresh Spotlight (`mdimport`) and LaunchServices (`lsregister -f`). Linux and macOS stage the new copy under a hidden sibling folder (keeping the real name so Spotlight never caches `.new`) and swap it in by rename, so a running instance keeps working. Windows: `--win nsis`, then `Duckvert-<version>-x64.exe /S` (per-user, `%LOCALAPPDATA%\Programs\duckvert`, Start menu). `--no-package` skips packaging and installs what is in `dist/`. Agents run it after every change (AGENTS.md) |
| `npm run app:uninstall` | Remove what `app:install` wrote, plus the right-click entry (section 16) that copy added: Linux, the Dolphin, Nautilus and Nemo files whose command points at it; macOS, the Quick Action if it points at `~/Applications/Duckvert.app`; Windows, the silent uninstaller (`Uninstall Duckvert.exe /S`), whose `installer.nsh` removes the registry key |

`postinstall` downloads the Electron binary, then runs `engines:fetch` (skipped when the
binaries exist and match the lock file; `DUCKVERT_SKIP_ENGINES=1` skips it entirely).

## 4. Format catalogue — `src/shared/formats.ts`

```ts
export type Category = 'image' | 'video' | 'audio' | 'document' | 'pdf' | 'markup' | 'data';

export interface Format {
  id: string;              // 'jpg'
  label: string;           // 'JPEG'
  extensions: string[];    // ['jpg', 'jpeg']
  mime: string[];
  category: Category;
}

export const FORMATS: Record<string, Format>;
export function formatFromExtension(ext: string): Format | undefined;
```

Detection (`src/main/inspect.ts`): read the first 4,100 bytes and match them against a
signature table for the catalogue's formats (magic numbers; the `ftyp` brand for MP4, MOV,
M4A, HEIC and AVIF; the EBML doctype for MKV and WebM; the `mimetype` entry for ODF files).
OOXML files (docx, xlsx, pptx) are ZIP archives told apart by their extension. If a
signature matches, use it. Otherwise fall back to the extension — text
formats (csv, json, md, svg, html, txt) have no signature. If content and extension
disagree, content wins and the file row shows a note.

Details settled while building it (M1):

- Generic MP4 brands (`isom`, `mp42`, …) with no more specific compatible brand keep an
  `.m4a`, `.mov`, `.3gp` or `.mp4/.m4v` extension; otherwise the file is `mp4`. `mif1`/`msf1`
  with an `avif` compatible brand is AVIF, without it HEIC.
- MPEG-TS needs the `0x47` sync byte at offsets 0 and 188 (and 376), so a TypeScript source
  named `.ts` is not taken for video.
- `%PDF-` must be at offset 0 unless the extension is `.pdf` (then anywhere in the first
  1,024 bytes). BMP needs a valid DIB header, ICO an image count ≥ 1, MPEG audio a valid
  bitrate and sample rate. A file starting with a UTF-16 byte-order mark is never MP3.
- Text formats (csv, json, md, …) containing a zero byte in the head and no UTF-16 mark are
  refused as binary.
- An ODF `mimetype` other than text/spreadsheet/presentation, and a ZIP named `.odt/.ods/.odp`
  without that entry, are unsupported.
- Folder expansion keeps the order of paths given directly and never skips them even when
  hidden; inside folders it sorts by name, skips hidden entries, `.duckvert-partial-*`,
  named pipes, sockets and devices, and de-duplicates by real path. Errors (broken links,
  unreadable paths) become rows with a reason and do not count towards the 5,000-file limit.
- `FileInfo` carries `reason` for unsupported files. The image runner names its TIFF output
  `.tif`.

## 5. Converter contract — `src/converters/types.ts`

```ts
export type Op = 'convert' | 'compress' | 'merge' | 'split';
export type Arity = 'one-to-one' | 'many-to-one' | 'one-to-many';
export type Lane = 'light' | 'heavy' | 'office';

export interface Route {
  op: Op;
  from: string[];   // format IDs accepted as input
  to: string[];     // format IDs produced; empty for 'compress' (output = input format)
  arity: Arity;
}

export interface ConverterDescriptor {
  id: string;                                   // folder name
  lane: Lane | ((route: ResolvedRoute) => Lane); // any route that runs LibreOffice returns 'office'
  engine?: 'libreoffice';                       // set if every route needs it
  needsEngine?(route: ResolvedRoute): boolean;  // or decide per route (markup → docx)
  routes: Route[];
  options(route: ResolvedRoute): OptionField[];
}

export interface ResolvedRoute { op: Op; from: string[]; to: string }

export interface RunRequest {
  op: Op;
  inputs: JobInput[];                           // absolute paths
  to: string;
  options: Record<string, OptionValue>;        // validated, defaults filled
  stagingDir: string;                           // write outputs here, nowhere else
  baseName: string;                             // suggested stem for outputs
}

export interface RunContext {
  signal: AbortSignal;
  progress(fraction: number | null, note?: string): void;   // null = indeterminate
  log(line: string): void;
  spawned(pid: number): void;   // report a child so main can tree-kill it
  engines: { ffmpeg: string; ffprobe: string; soffice?: string; loProfileDir?: string; officeTimeoutMs?: number };
  host: { printToPdf(htmlPath: string, outPath: string, page: PageSetup): Promise<void> };
}

export interface RunResult {
  outputs: string[];        // paths inside stagingDir, in order
  warnings: Warning[];      // { code, message }
  skipped?: 'already-optimal';
  keepNames?: boolean;      // several outputs keep their own names (one CSV per sheet)
  allowEmpty?: boolean;     // an empty output is the honest result (text of a scanned PDF)
}

export interface ConverterRunner {
  id: string;
  run(req: RunRequest, ctx: RunContext): Promise<RunResult>;
}
```

Rules for runners:

- Open inputs read-only. Write only under `stagingDir`.
- Run engines through `lib/engine.ts` (`runEngine(ctx, cmd, args)`), which wires the signal,
  PID reporting and the job log into `lib/spawn.ts`.
- Start child processes only through `lib/spawn.ts`, which takes an argument array, never
  uses a shell, registers the child for cancel, and reports its PID to main.
- Honour `ctx.signal`; throw `ConvertError('cancelled')` when aborted.
- Throw `ConvertError(code, message)` for expected failures. Anything else becomes `internal`.
- Check that each output exists and is not empty before returning it.

### Options — `src/shared/options.ts`

```ts
export type OptionValue = string | number | boolean | null;
type Base = { key: string; label: string; help?: string; showIf?: { key: string; equals: OptionValue | OptionValue[] } };

export type OptionField =
  | (Base & { kind: 'enum'; choices: { value: string; label: string }[]; default: string })
  | (Base & { kind: 'number'; min: number; max: number; step: number; unit?: string; default: number })
  | (Base & { kind: 'boolean'; default: boolean })
  | (Base & { kind: 'size'; default: number | null })     // bytes; null = no limit
  | (Base & { kind: 'text'; pattern?: string; placeholder?: string; default: string })
  | (Base & { kind: 'color'; default: string });

export function validateOptions(fields: OptionField[], raw: unknown):
  { ok: true; values: Record<string, OptionValue> } | { ok: false; errors: Record<string, string> };
```

The renderer renders a form from `OptionField[]` with one generic component. Main calls
`validateOptions` before queueing: unknown keys are rejected, missing keys get defaults,
numbers are clamped. The shared key for a size limit is `maxBytes`.

### Registry — `src/main/registry.ts`

`resolve(op, fromFormats, to)` returns the descriptor whose route matches: every input
format is in `route.from`, `to` is in `route.to`, and the input count fits the arity. A
unit test expands every route of every descriptor and fails on a duplicate `(op, from, to)`.

## 6. Converters

| ID | Routes (see CONVERSIONS.md) | Lane | Engine |
|---|---|---|---|
| `image` | image ↔ image; compress images | light | sharp, ffmpeg bridge (HEIC, BMP, ICO) |
| `video` | video ↔ video; video → audio; compress video | heavy | ffmpeg |
| `gif` | video ↔ gif; compress gif | heavy | ffmpeg |
| `audio` | audio ↔ audio; compress audio | light | ffmpeg |
| `pdf-from-images` | image(s) → pdf | light | sharp, pdf-lib |
| `pdf-merge` | pdf… → pdf | light | pdf-lib |
| `pdf-split` | pdf → pdf parts | light | pdf-lib |
| `pdf-compress` | compress pdf | light | pdf-lib, sharp |
| `pdf-to-images` | pdf → png, jpg, webp | light | pdfium, sharp |
| `pdf-to-text` | pdf → txt | light | pdfium |
| `office` | office families; pdf → docx | office | LibreOffice |
| `markup` | md, html → html, pdf, docx | light; office for docx routes | markdown-it, host print, LibreOffice |
| `data` | csv, tsv, json, yaml, xml, xlsx; csv → pdf | light | own CSV, ZIP and XLSX code; yaml; fast-xml-parser; host print (csv → pdf) |

### 6.1 In-house ZIP and XLSX

Duckvert reads and writes XLSX with its own code instead of a spreadsheet package. An XLSX
file is a ZIP archive of XML parts, so there are two modules:

| Module | File | Does |
|---|---|---|
| ZIP | `src/converters/lib/zip.ts` | Reads and writes ZIP archives with `node:zlib` (stored and deflate; no ZIP64, no encryption) |
| XLSX | `src/converters/data/xlsx.ts` | Reads cell values (text, numbers, booleans, dates as ISO text, formula results) and writes plain sheets |

The full build specification — byte layouts, XML parts, cell-type and date rules, limits,
errors and the test plan — is in [XLSX-LIBRARY.md](XLSX-LIBRARY.md). Implement from that
document and keep it current.

## 7. Jobs — `src/shared/jobs.ts`

```ts
export interface JobInput {
  path: string;
  format: string;
  pages?: string;                // merge of PDFs only: '3,1-2', in this order; absent = all pages
}

export interface JobSpec {
  op: Op;
  inputs: JobInput[];
  to: string;
  options: Record<string, OptionValue>;
  outputDir: string | null;      // null = next to the first input
}

export type JobStatus = 'queued' | 'waiting-engine' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  spec: JobSpec;
  converterId: string;
  lane: Lane;
  status: JobStatus;
  progress: number | null;       // 0..1, null = indeterminate
  note?: string;                 // 'pass 2 of 2'
  inputBytes: number;
  outputs: { path: string; bytes: number }[];
  warnings: Warning[];
  skipped?: 'already-optimal';
  error?: { code: ErrorCode; message: string; file?: string; log: string[] };
}

export type ErrorCode =
  | 'unsupported-route' | 'input-unreadable' | 'input-corrupt' | 'encrypted-pdf'
  | 'shape-mismatch' | 'too-large' | 'engine-missing' | 'engine-failed' | 'timeout'
  | 'disk-full' | 'permission-denied' | 'cancelled' | 'internal';

export type JobEvent =
  | { type: 'added'; job: Job }
  | { type: 'updated'; id: string; patch: Partial<Job> }
  | { type: 'removed'; id: string };
```

A merge that arranges pages lists a file once per run of its pages, so pages of several files can
alternate: `[{ a, pages: '1-2' }, { b, pages: '1' }, { a, pages: '3' }]` (at most 20,000 inputs).
`inputBytes` and the worker's input check count such a file once. `pdf-merge` reads each file once
and copies all its wanted pages in one call, so fonts and images the pages share are stored once.
When pages are left out it first blanks them with `isolatePages` (`lib/pdf.ts`, shared with
`pdf-split`), because links would otherwise pull their content into the result.

The renderer maps `ErrorCode` to user-facing text in one place (`renderer/src/lib/messages.ts`).
`error.log` holds the last 200 lines the runner logged. `error.file` is the path of the input that
caused the failure. A runner that takes several inputs (merge, images → PDF) wraps the work on each
one in `forInput` (`src/converters/lib/for-input.ts`), which sets it; the PDF tools screen puts the
file's name in front of the message.

### Queue — `src/main/queue/queue.ts`

- Three FIFO lanes with limits from settings (`light`: auto = `clamp(floor(cores / 2), 1, 4)`; `heavy`: 1; `office`: 1).
- `enqueue(specs)` validates, resolves, creates jobs, emits `added`.
- A job whose converter needs LibreOffice calls `engines.libreoffice.ensure()`. If absent,
  status becomes `waiting-engine` and an `engines:event { type: 'needed' }` goes to the
  renderer. Install success moves waiting jobs to `queued`; decline fails them with `engine-missing`.
- Progress updates to the renderer are throttled to 10 per second per job.
- `cancel(ids)`: queued jobs become `cancelled` at once; running jobs go through the worker cancel sequence.
- `retry(ids)` re-enqueues a copy of the spec.
- When the queue drains with the window unfocused and `notifyOnFinish` on, show an OS
  notification. While jobs run, set the taskbar/dock progress with `win.setProgressBar`.

## 8. Worker protocol — `src/main/queue/worker-pool.ts`, `src/worker/index.ts`

Workers are created with `utilityProcess.fork()` from a second entry of the main build.

| Direction | Message |
|---|---|
| worker → main | `{ type: 'ready' }` |
| main → worker | `{ type: 'run', jobId, converterId, request, engines }` |
| worker → main | `{ type: 'spawned', jobId, pid }` |
| worker → main | `{ type: 'progress', jobId, fraction, note? }` |
| worker → main | `{ type: 'log', jobId, line }` |
| worker → main | `{ type: 'host-call', callId, method: 'printToPdf', args }` |
| main → worker | `{ type: 'host-result', callId, ok, error? }` |
| worker → main | `{ type: 'result', jobId, ok: true, outputs, warnings, skipped? }` |
| worker → main | `{ type: 'result', jobId, ok: false, error: { code, message, file? } }` |
| main → worker | `{ type: 'cancel', jobId }` |
| main → worker | `{ type: 'preview', id, path, page }` (preview worker only) |
| worker → main | `{ type: 'preview-result', id, ok: true, pages, image }` or `{ …, ok: false }` |

Cancel sequence:

1. Main sends `cancel`. The worker aborts the signal; `lib/spawn.ts` kills each child's
   process tree (POSIX: children are spawned detached and killed with `process.kill(-pid, 'SIGKILL')`;
   Windows: `taskkill /PID <pid> /T /F`). The worker replies with a `cancelled` result and exits.
2. If no result arrives in 2 seconds, main kills the worker and tree-kills every PID from `spawned`.
3. Main deletes the staging folder and starts a fresh worker when the lane next needs one.

A worker that exits without a result fails its job with `internal` and the exit code in the log.

Settled at M1:

- The protocol types live in `src/converters/types.ts` (`RunMessage`, `WorkerToMain`, …),
  which main may import. The worker's message loop is `src/worker/loop.ts`, separate from the
  `parentPort` wiring in `src/worker/index.ts`, so it can be tested in-process.
- Main shape-checks every worker message and ignores (and logs) malformed ones. `host-call`
  arguments are checked before `printToPdf` runs; an unknown method returns an error.
- A worker that was sent `cancel` is marked retiring and never takes another job, even if
  it answers; it exits by itself and is killed when its result arrives.
- When main gives up on a worker (cancel timeout, ready timeout), it settles the job first and
  then kills the process, so the exit that follows is not reported as a crash.
- POSIX tree-kill uses `SIGKILL` on the process group straight away. On Windows `taskkill` is
  run by full path (`%SystemRoot%\System32\taskkill.exe`) so a file in the current folder
  cannot stand in for it. PIDs ≤ 1 are never killed.
- PDF previews (`src/main/host/pdf-preview.ts`) are not jobs. They have one worker of their own,
  outside the lanes, started for the first preview and stopped after 60 s idle. It takes one
  page at a time, renders it at 320 px (`src/converters/lib/pdf-preview.ts`) and sends the JPEG back
  in the message; nothing is written to disk. The last file stays open in the worker until another
  one is asked for or it changes on disk, so its other pages do not read it again. A page that
  takes over 30 s, or ends the worker, has no preview, and the next one gets a new worker.
- Children get a cleaned environment: every `ELECTRON_*` and `NODE_*` variable is removed.

## 9. Staging, commit and naming — `src/main/queue/staging.ts`, `commit.ts`, `src/shared/naming.ts`

1. Destination folder = `spec.outputDir` or the folder of the first input. If it is not
   writable, fail with `permission-denied` before starting.
2. Create `<dest>/.duckvert-partial-<jobId>/` (hidden attribute on Windows). Record it in
   `<userData>/staging-journal.json`.
3. Run the job. The runner returns output paths inside staging.
4. Commit:
   - One output: final name `<stem>.<ext>`; Compress uses `<stem>-compressed.<ext>`; merge
     uses the first input's stem plus `-merged`.
   - Several outputs: create folder `<stem>/` (collision rule applies to the folder) and
     move the files in as `<stem>-001.<ext>`, zero-padded to the count.
   - Collision rule from settings: `rename` adds ` (1)`, ` (2)`, …; `overwrite` replaces;
     `skip` ends the job as done with a `skipped-existing` warning.
   - Reserve the final name by creating it with the exclusive flag (`wx`), then rename
     over it, so two jobs finishing together cannot pick the same name.
5. Remove the staging folder and its journal entry, and only then publish the job's terminal
   status, so whoever sees `done` or `failed` also sees a clean destination.
6. At start-up, delete every folder still in the journal (only folders named
   `.duckvert-partial-*`; symlinks are skipped). The journal entry is written *before* the
   staging folder is created, so a crash between the two cannot leave an unrecorded folder;
   interrupted journal writes (`staging-journal.json.*.tmp`) are deleted at start-up. If the
   staging folder itself cannot be removed (its parent became read-only), its contents are
   deleted and the journal keeps the entry for the next start.

Details: the staging folder is created with a non-recursive `mkdir`, so an existing entry of
that name (including a planted symlink) makes the job fail with `permission-denied` instead
of writing through it. A name reserved with `wx` is removed again if the move fails. Several
outputs normally become `<stem>-001.<ext>`; with `keepNames` they keep the runner's names.
Collision checks compare names through `nameKey` (NFC, and case-folded on Windows and macOS).
Folder names use `pickFreeName(…, 'folder')`, which treats the whole name as the stem
(`archive.tar (1)`, not `archive (1).tar`). Windows reserved names get `_` after the part
before the first dot (`com1_.tar.gz`). The file operations commit uses are in the exported
`commitFs` object so tests can simulate `ENOSPC`.

`skipped: 'already-optimal'` from a Compress runner commits nothing; the job is `done` with that flag.

## 10. ffmpeg — `src/main/engines/ffmpeg.ts`, `src/converters/lib/ffmpeg*.ts`

**Binaries.** `scripts/fetch-engines.mjs` reads `engines.lock.json`, downloads the archives
for the current platform, checks size and SHA-256, and extracts them into
`resources/bin/<platform>-<arch>/` laid out as `bin/ffmpeg`, `bin/ffprobe` (`.exe` on
Windows, with the DLLs beside them) and, on Linux, `lib/`. Pinned at M0:

| Platform | Build | Source |
|---|---|---|
| linux-x64 | n9.0.2-39 GPL **shared** | BtbN FFmpeg-Builds, tag `autobuild-2026-10-31-12-59`, `…-linux64-gpl-shared-9.0.tar.xz` (65 MB) |
| win32-x64 | n9.0.2-39 GPL **shared** | Same tag, `…-win64-gpl-shared-9.0.zip` (82 MB) |
| darwin-arm64 | 9.1 GPL static | ffmpeg.martin-riedl.de release build `1795207104_9.1`, `ffmpeg.zip` and `ffprobe.zip` (27 MB each; SHA-256 published beside each file) |

Why these:

- BtbN replaces "latest" daily and deletes daily builds after about two weeks, but keeps the
  last build of each month. The lock file therefore points at a month-end tag.
- The static BtbN builds are 173 MB per binary (ffmpeg and ffprobe each carry every library),
  which would push installers past the 200 MB budget (K-07). The shared builds carry one copy
  of the libraries (about 190 MB unpacked, 65 MB compressed).
- BtbN does not build for macOS. Martin Riedl's arm64 release build has all nine required
  encoders. It is ffmpeg 9.1 rather than 9.0.2; the arguments the app uses exist in both.

The Linux shared binaries find their libraries through `RPATH=$ORIGIN/../lib`. The fetch
script replaces each library's version symlinks with the real file under its SONAME, so the
package carries no symlinks, and removes `ffplay`, headers and pkg-config files.

After fetching, the script runs `ffmpeg -version` and `ffmpeg -encoders` and fails if any of
`libx264`, `libx265`, `libvpx-vp9`, `libsvtav1`, `libmp3lame`, `libopus`, `libvorbis`, `aac`,
`flac` is missing.

At run time the engine root is `process.resourcesPath/ffmpeg/` when packaged and
`resources/bin/<platform>-<arch>/` in development (`src/main/engines/ffmpeg.ts`); the
executables are `<root>/bin/ffmpeg` and `<root>/bin/ffprobe`. ffmpeg is never taken from `PATH`.

**Invocation.** Every call starts with:

```
ffmpeg -hide_banner -nostdin -y -protocol_whitelist file,pipe -progress pipe:1 -nostats -f <demuxer> -i <absolute input> …
```

The demuxer is forced from the detected format (`lib/ffmpeg-args.ts`, `demuxerArgs`): mp4,
mov, m4a, 3gp and heic → `mov`; mkv, webm → `matroska`; ts → `mpegts`; wmv, wma → `asf`;
png, bmp → `image2 -pattern_type none`; and so on. `-protocol_whitelist file,pipe` alone does
not stop a playlist (HLS, concat) from reading other local files through the allowed `file`
protocol; forcing the demuxer does, and it also stops a `%d` in a file name from being read as
an image-sequence pattern (I-VID-23). ffprobe gets the same `-f`. The output muxer is forced
with `-f` too, so the extension never decides it.

Code layout: `lib/probe.ts` (run and parse ffprobe), `lib/progress.ts` (the `-progress`
parser), `lib/ffmpeg-plan.ts` (pure argument builders for video, audio and GIF),
`lib/media-run.ts` (encode with progress, two-pass, the audio job shared by `audio` and video →
audio).

**Probe.** `ffprobe -v error -print_format json -show_format -show_streams <input>` gives
duration, codecs, dimensions, frame rate and bitrate. Cache per input within a job.

**Progress.** Parse `out_time_us=` lines from stdout; fraction = `out_time_us / (duration × 1e6)`.
Two-pass encodes report pass 1 as 0–0.5 and pass 2 as 0.5–1, with a note.

**Stream copy.** Allowed codecs per container:

| Container | Video | Audio |
|---|---|---|
| mp4, mov | h264, hevc, av1 | aac, mp3, alac (mov) |
| webm | vp8, vp9, av1 | opus, vorbis |
| mkv | any | any |
| avi | never copied | never copied |

Video and audio are decided independently: copy what fits, encode the rest. Video is not
copied when the user picked a codec other than the container's default and other than the
source's (that choice means "re-encode to this"). Audio is copied only at the container's
default audio bitrate. Matroska takes every subtitle as it is, except MP4's `mov_text`, which
becomes SRT.

**Fixed flags.** mp4/mov: `-movflags +faststart`. Every encoded video: `-pix_fmt yuv420p`.
HEVC in mp4/mov: `-tag:v hvc1`. Scaling: `scale=-2:<height>` and never above the source height
(compared with the displayed height, after rotation); odd sizes are made even with
`scale=trunc(iw/2)*2:trunc(ih/2)*2`. Metadata: `-map_metadata 0 -map_chapters 0`.

**Encoders.** H.264 `libx264 -crf N -preset veryfast|medium|slow`; H.265 `libx265` the same;
VP9 `libvpx-vp9 -crf N -b:v 0 -deadline good -cpu-used 5|3|1 -row-mt 1`; AV1 `libsvtav1 -crf N
-preset 10|8|5`; MPEG-4 Part 2 `mpeg4 -q:v 3|5|8` (it has no CRF). The three speed values map
to Faster, Balanced, Slower. A custom CRF is clamped to the codec's range (0–51 for H.264/H.265,
0–63 for VP9/AV1, 2–31 for MPEG-4).

**Two-pass (size targets).** H.264 and VP9 use `-pass 1|2 -passlogfile <staging>/.pass`, pass 1
writing `-f null` to the platform's null device; H.265 uses `-x265-params pass=N:stats=…`; AV1
(SVT-AV1) runs one bitrate pass. If the result is over the limit, the whole encode runs once
more with the corrected bitrate. Pass logs are deleted from staging afterwards.

**Audio.** Output muxers are forced (`mp3`, `mp4` for m4a, `adts` for aac, `ogg`, `opus`,
`flac`, `wav`, `aiff`). Cover art (an `attached_pic` stream) is kept for mp3, m4a and flac.
5.1 sources are folded to stereo for mp3, aac and m4a. libvorbis has no bitrate modes below
44.1 kHz at common bitrates, so Ogg output is resampled to 44.1 kHz when the source is lower,
and its bitrate is clamped (mono 32–192 kbps, stereo 48–320 kbps). An audio stream is copied
unchanged when its codec already matches the target and no rate, channel or bitrate option
asks for a change. Video → audio from a file without sound fails with `shape-mismatch`. A size
option on a file whose length is unknown fails with `unsupported-route`.

**Compress (video).** Keeps the source codec when the container supports it (otherwise the
container default); the levels map to the High/Balanced/Small CRF; Strong also caps the height
at 720. Stream copy is off.

## 11. LibreOffice — `src/main/engines/libreoffice/`

### Locate

Checked in order; the first candidate that answers `--version` within 5 seconds wins and
is cached for the session.

1. `settings.libreoffice.customPath`
2. Private copy under `<userData>/engines/libreoffice/<version>/`
3. System install:

| OS | Candidates |
|---|---|
| Linux | `soffice` and `libreoffice` on `PATH`; `/usr/bin/soffice`; `/usr/lib/libreoffice/program/soffice`, `/usr/lib64/libreoffice/program/soffice`; `/opt/libreoffice*/program/soffice` (newest first, compared numerically) |
| Windows | `%ProgramFiles%\LibreOffice\program\soffice.com`; `%ProgramFiles(x86)%\…`; the path in `HKLM\SOFTWARE\LibreOffice\UNO\InstallPath` |
| macOS | `/Applications/LibreOffice.app/Contents/MacOS/soffice`; `~/Applications/…` |

Flatpak and Snap installs are not used (their sandboxes cannot read arbitrary user files).
On Windows use `soffice.com`, the console wrapper, so exit codes and output are reliable.

Code: `src/main/engines/libreoffice/` — `candidates.ts` (pure candidate lists per OS),
`locate.ts` (the cached locator; `--version` with a 5 s limit), `download.ts` (the app's only
network code), `install.ts`, `platform-linux.ts` / `platform-win.ts` / `platform-mac.ts`,
`ar.ts`, `manager.ts` (status, install, remove, choose; wired to the queue and IPC). The
argument builders and the profile URL are in `src/shared/soffice.ts`, because the office
runner needs them too. The private profile is `<userData>/lo-profile`.

A system install is accepted when `--version` answers; it is not test-converted. A Linux
distribution install without the Writer, Calc and Impress packages answers `--version` but
cannot open documents (Fedora's `libreoffice-core` alone, for example); such a job fails with
`input-corrupt` ("LibreOffice could not open this document"). Choosing the private copy in
Settings avoids it.

### Lock file — `engines.lock.json`

```json
{
  "libreoffice": {
    "version": "26.8.3",
    "build": "26.8.3.1",
    "platforms": {
      "win32-x64":    { "url": "https://downloadarchive.documentfoundation.org/libreoffice/old/26.8.3.1/win/x86_64/LibreOffice_26.8.3_Win_x86-64.msi", "sha256": "…", "size": 0 },
      "darwin-arm64": { "url": "…/mac/aarch64/LibreOffice_26.8.3_MacOS_aarch64.dmg", "sha256": "…", "size": 0 },
      "linux-x64":    { "url": "…/deb/x86_64/LibreOffice_26.8.3_Linux_x86-64_deb.tar.gz", "sha256": "…", "size": 0 }
    }
  },
  "ffmpeg": { "…": "same shape" }
}
```

Use `downloadarchive.documentfoundation.org/libreoffice/old/<build>/`, which keeps every
release; the `stable/` tree drops old versions. File names carry the full build
(`LibreOffice_26.8.3.1_Linux_x86-64_deb.tar.gz`). `scripts/update-engine-lock.mjs <build>`
fills URL, `sha256` and `size` from the `.mirrorlist` page next to each file (it redirects to
`download.documentfoundation.org`, also allowed). The dialog shows `size` from this file.
Pinned at M3: **26.8.3.1** — Linux 221,377,373 bytes, Windows 376,311,808, macOS 300,731,117.

`engines.lock.json` ships inside the app (electron-builder `files`) and is read at run time
from the app folder. The unpackaged-only hook `DUCKVERT_TEST_LOCK` replaces it, and only a
lock file given that way may point at `http://127.0.0.1` (for tests with a local server).

### Install

```ts
interface InstallProgress { phase: 'download' | 'verify' | 'extract' | 'test'; fraction: number | null }
install(onProgress, signal): Promise<{ path: string; version: string }>
```

1. Download to `<userData>/engines/downloads/<file>.part` with redirects followed and
   `Range` resume. HTTPS for the first request; mirrors may redirect, and integrity comes
   from the hash, not the transport. Redirects are followed by hand (at most 5; a loop fails
   with a clear reason); no credentials or cookies are sent. A `Content-Length` (200) or
   `Content-Range` total (206) that differs from the pinned size is rejected before any data
   is kept. A connection that delivers nothing for 30 s counts as stalled. A dropped
   connection is resumed automatically twice from what is on disk; after that the `.part`
   file stays for the next attempt.
2. Verify SHA-256. On mismatch delete the file and fail.
3. Extract into `<userData>/engines/libreoffice/<version>.tmp/`:

| OS | Method |
|---|---|
| Windows | `msiexec /a <msi> /qn TARGETDIR=<dir>` (administrative install: unpacks only, no elevation, no registry entries). Binary: `<dir>\program\soffice.com` |
| macOS | `hdiutil attach -nobrowse -readonly -noautoopen -noverify -mountpoint <tmp> <dmg>` (already verified by SHA-256); `ditto <tmp>/LibreOffice.app <dir>/LibreOffice.app`; `hdiutil detach <tmp>`. Binary: `<dir>/LibreOffice.app/Contents/MacOS/soffice` |
| Linux | Untar the archive; for each `DEBS/*.deb` read the `ar` container with a small built-in reader, extract its `data.tar.*` member, and unpack that with the system `tar`. Binary: `<dir>/opt/libreoffice<maj.min>/program/soffice` |

4. The self-test allows 30 seconds for `--version`, then 180 seconds to convert a one-line
   text file to PDF. Both steps accept cancellation. A newly unpacked macOS copy took
   6.1 seconds to answer on first launch and 1.6 seconds on the next launch. The normal
   locator keeps its 5-second limit per candidate.
5. Rename `<version>.tmp` to `<version>`; delete the download.
6. On any failure or cancel, delete the partial folder. On Linux, if the self-test fails
   (missing system libraries), the error suggests the distribution package:
   `sudo dnf install libreoffice` or `sudo apt install libreoffice`. Cancel also deletes the
   download (partial or complete); a hash mismatch deletes it; only a dropped or stalled
   connection keeps the `.part` file for resume. Two install requests at once share one
   install.

Windows: the admin-install layout is `<dir>\program\soffice.com` (confirmed for 26.8.3.1 in
CI; `<dir>\LibreOffice\program\soffice.com` and `<dir>\PFiles64\LibreOffice\program\soffice.com`
are also accepted in case a future release changes layout).

### Run

```
soffice --headless --norestore --nolockcheck --nodefault --nofirststartwizard \
  -env:UserInstallation=file://<userData>/lo-profile \
  --convert-to <filter> --outdir <stagingDir> <absolute input>
```

- The private profile (`-env:UserInstallation`) is mandatory: without it, a LibreOffice the
  user has open swallows the request and nothing is written.
- The profile is kept offline by `src/main/engines/libreoffice/profile.ts`. Before every job
  the manager merges internet and security items into `<profile>/user/registrymodifications.xcu`
  (`oor:op="fuse"`): under `/org.openoffice.Inet/Settings`, `ooInetProxyType` 1 (manual),
  `ooInetHTTPProxyName`, `ooInetHTTPSProxyName` and `ooInetFTPProxyName` `127.0.0.1`, their
  ports 9, `ooInetNoProxy` empty; under `/org.openoffice.Office.Common/Security/Scripting`,
  `BlockUntrustedRefererLinks` and `DisableMacrosExecution` both `true`.
  Without this, LibreOffice 26.8 fetched an HTML file's remote stylesheet and background image
  during HTML → DOCX (S-16); `BlockUntrustedRefererLinks` also blocks external file and Windows
  `\\server\share` links from documents outside trusted locations.
- PDF → DOCX adds `--infilter=writer_pdf_import`. HTML → DOCX adds
  `--infilter="HTML (StarWriter)"` so the document opens in Writer rather than Writer/Web.
  Every `.ppt` input adds `--infilter="MS PowerPoint 97"`: left to guess, LibreOffice opens a
  damaged `.ppt` as a Writer document, and on Windows the PowerPoint export then aborts soffice
  without a file (Windows Error Reporting logged the crash and once held the exit past 30 s).
  Named, the import fails at once with "source file could not be loaded" (`input-corrupt`).
- LibreOffice can exit 0 without writing a file. Treat a missing or empty output as
  `engine-failed`. It exits 1, printing "source file could not be loaded" on stdout, for a
  document it cannot open; that is `input-corrupt`. The runner (`lib/office-run.ts`) converts
  into `<staging>/.lo-out/`, takes the one file there and renames it.
- Filters: `txt` is written as `txt:Text (encoded):UTF8` (UTF-8, not the legacy code page);
  `csv` as `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true` (comma, double
  quote, UTF-8, quoting only where needed); the PDF export filter follows the document type
  (`writer_pdf_Export`, `calc_pdf_Export`, `impress_pdf_Export`), always with `Quality`, and with
  `SelectPdfVersion` = 2 for PDF/A-2b.
- Time limit per file from settings (default 300 s); on expiry kill the process tree and fail with `timeout`.

## 12. Print to PDF — `src/main/host/print-to-pdf.ts`

- One hidden `BrowserWindow`, created on first use: `sandbox: true`, `javascript: false`,
  no preload, its own in-memory session (`partition: 'print'`), `backgroundThrottling: false`.
- The window is never shown, so Chromium lowers its renderer's process priority, and on a busy
  macOS machine that renderer starved: the first loads stalled past the 120 s limit. Reproduced
  on CI with every core kept busy and no LibreOffice installed (in the `ci` job LibreOffice's
  tests were the load). Main therefore starts with `--disable-renderer-backgrounding`
  (`preparePrintRenderer()`, called before ready; the test print helper does the same). The
  window also holds `powerSaveBlocker.start('prevent-app-suspension')` from load until the PDF
  is written, so App Nap cannot suspend a print while Duckvert is in the background.
- Load the HTML file, wait for `did-finish-load`, call `webContents.printToPDF({ pageSize, landscape, margins, printBackground })`, write the buffer to `outPath`.
- Calls are serialised. Markdown is rendered to a temporary HTML file in the staging folder
  first, with a `<base href>` pointing at the source folder so relative images resolve.

Settled at M5:

- Three files: `print-to-pdf.ts` (pure: preferences, request filter, page setup, the
  serialised host with a 120 s limit per page), `print-window.ts` (the Electron window and
  session; denies permissions, downloads, navigation, redirects, pop-ups and webviews) and
  `print-call.ts` (checks a worker's call).
- The worker does not choose what the window may read. Main checks each `printToPdf` call
  against the running job: the page must be the job's input or a file in its staging folder,
  the PDF a `.pdf` in staging, the page setup one of the documented values. The allowed
  folders are the page's folder and, for a staged page, the source's folder. The request
  filter then allows `file:` URLs inside those folders (after resolving `..` and symlinks),
  `data:` sub-resources, and nothing else; `file://server/…` is refused.
- The staged page is `<staging>/duckvert-page.html`, deleted after printing.
- After a failed or timed-out page the window is destroyed; the next call makes a new one.
- The print window counts as a window, so main closes it when the main window closes;
  otherwise `window-all-closed` would not fire and the app would not quit.
- Markup → DOCX writes the page through `offlineHtml` (`src/converters/markup/render.ts`)
  before LibreOffice opens it, and LibreOffice's profile blocks its network access (section 11).
- CSV → PDF uses the same window. `src/converters/data/table-page.ts` works out the font,
  orientation and column widths itself (`table-layout: fixed`) and writes the page. It cannot know
  which system font will be used, so it counts each character at its width in the widest common ones
  (DejaVu Sans, San Francisco, Inter) and shares out some of the room left on the page; with an
  average width, numbers broke over two lines on Ubuntu and macOS. Chromium's time
  to print one table grows much faster than its length (50,000 cells took a few seconds, 500,000
  failed after 55 s), and no CSS changed that, so a table is printed in parts of at most 20,000
  cells or 1,000,000 characters, one `printToPdf` call each, joined by `joinPdfs`
  (`src/converters/lib/pdf.ts`). 500,000 cells then take about 20 s.
- Integration tests print with this same code in a helper Electron process
  (`tests/helpers/print-host.ts`); see TESTING.md.

## 13. Max file size and compression — `src/converters/lib/size-target.ts`

Numbers here are starting values; tune them against the fixtures.

**Images (jpg, webp, avif).** Try quality 95 first (a generous target costs one encode);
otherwise search 20–94 for the highest value whose encoded buffer is ≤ `maxBytes`. Each try is
placed where the sizes seen so far say the limit is crossed (log size against
`-log(101 - quality)`, close to a straight line for all three encoders), but never so far off
centre that a binary search could not finish in the tries left. That is still at most 8 encodes
per round, in memory (the first at 95, then 7 that can resolve 75 values exactly); it is usually
about 5, and 3 instead of 8 when even quality 20 is too big. Measured over 120 cases, it used 31%
fewer encodes than plain binary search and chose the same quality every time. If quality 20 is still too big, scale both dimensions by
`sqrt(maxBytes / size) × 0.95` and search again; at most 4 rounds. A size target wins over the
quality option.

**GIF written by the `image` converter (still or animated, via sharp).** Palette of 256, 128,
then 64 colours, then the 64-colour version scaled down as above. The frame-rate ladder below
is for the ffmpeg-based `gif` converter.

**PNG.** Try, in order, and stop at the first that fits: lossless at maximum effort;
palette with 256, 128, 64 colours; then palette 64 with dimensions scaled as above.

**GIF.** Lower the frame rate (to 15, then 10), then the width in steps of 20% (up to five
steps). Compress also limits the palette (128 colours, 64 at Strong) and `paletteuse` uses
`diff_mode=rectangle`: a fresh 256-colour palette never made a GIF from a palette-aware
encoder smaller in testing, while 128 colours took 12% off the fixture. Every attempt is kept until a smaller one replaces it, so the smallest result survives
when nothing fits.

**Video.**

```
total_kbps = maxBytes × 8 / duration_s / 1000 × 0.97        // 3% container overhead
audio_kbps = min(chosen audio bitrate, total_kbps × 0.2), snapped down to 128 / 96 / 64 / 48
video_kbps = total_kbps − audio_kbps
```

Lower the output height (1080 → 720 → 480 → 360 → 240) until
`video_kbps × 1000 / (width × height × fps) ≥ 0.04` (H.264; use 0.03 for H.265, VP9, AV1).
Encode in two passes with `-b:v`, `-maxrate 1.5×`, `-bufsize 2×`. If the result is over the
limit, run once more with the bitrate multiplied by `maxBytes / actual × 0.97`
(`encodeToSize`: never a third encode).

**Audio.** `kbps = maxBytes × 8 / duration_s / 1000 × 0.98`, snapped down to the codec's
ladder. Floors: 32 kbps (Opus 16 kbps).

**PDF.** Run the Light, Balanced, Strong settings in order and stop at the first that fits.

**When the limit cannot be met.** Keep the smallest result, mark the job `done`, and add
warning `target-size-missed` with the size reached.

**Compress.** Levels map to the settings in CONVERSIONS.md section 4, held for every format
in `src/converters/lib/compress-levels.ts` (U-SIZ-16 compares the two). A percentage target
becomes `maxBytes = inputBytes × percent`. If the result is not smaller than the input,
return `skipped: 'already-optimal'`.

**PDF helpers — `lib/pdf.ts`.** pdf-lib opens and writes; pdfium (WebAssembly) renders and
reads text. pdfium's `.wasm` is read from the package with `fs` and passed as `wasmBinary`, so
the library never reaches for `fetch`. Every PDF route opens its input with pdf-lib first (a
file that needs a password gives `encrypted-pdf`; an unreadable or page-less file gives
`input-corrupt`) and then with pdfium, which is stricter about damaged files. An `/Encrypt`
entry alone does not mean a password is needed: many PDFs are encrypted with an empty user
password only to carry restrictions. `parsePdf` therefore opens an encrypted file with
`password: ''`, and only an error that names the password or the encryption gives
`encrypted-pdf`. It also repairs what pdf-lib 2.11.1 gets wrong there: pdf-lib decrypts
cross-reference streams (never encrypted), fails to parse them, loses Info and ID, and would
write the stale stream with its `/Encrypt` entry back on save. Load PDFs through `parsePdf`,
not `PDFDocument.load`. pdfium's own render scaling floors the
page size before scaling, so PDF → images passes the exact pixel size instead. Page ranges
(`1-3, 7, 10-`) are parsed by `src/shared/pages.ts`, shared with the PDF tools screen.

**PDF image recompression — `pdf-compress/run.ts`.** Walk the document's indirect objects. Decode
each image listed below with sharp, cap the long edge at `dpi × (longest page side in inches)`,
re-encode it as JPEG at the level's quality, and replace the stream only if it is smaller. Save
with object streams.

- Recompressed: one filter (`DCTDecode`, or `FlateDecode` without `DecodeParms`), 8 bits per
  component, `DeviceRGB`, `DeviceGray` or `ICCBased` with 1 or 3 components (the colour space
  entry is kept), at least 2 KB. Everything else is skipped (indexed, CMYK, JBIG2, CCITT, JPX), as
  are image masks, images with `Decode` or `Mask`, and JPEGs that sharp reports as CMYK or with a
  different channel count from the dictionary.
- Grey images stay grey (`toColourspace('b-w')`). Soft masks (`SMask`) are kept as they are;
  a PDF viewer scales them to the image.
- Because a stream is replaced only when smaller, a JPEG already stored at a lower quality
  than the level's may keep its size at Light even when it is over the DPI cap.
- Size and percentage targets run Light, Balanced, Strong in turn on the original and keep
  the first that fits, or the smallest with `target-size-missed`. A missing size falls back
  to the level (as for images and media).
- A result not smaller than the input gives `skipped: 'already-optimal'` (text-only PDFs).

## 14. IPC — `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/ipc.ts`

Request/response (`ipcRenderer.invoke`):

| Channel | Request | Response |
|---|---|---|
| `files:inspect` | `{ paths: string[] }` | `{ files: FileInfo[]; truncated: boolean }` (folders expanded, at most 5,000 files) |
| `files:pick` | `{ multiple: boolean; category?: Category }` | same as `files:inspect` |
| `dialog:pickFolder` | — | `string \| null` |
| `pdf:preview` | `{ path: string; page: number }` (from 1) | `{ pages: number; image: string } \| null` (page count, and that page as a `data:image/jpeg` URL; null when there is none) |
| `jobs:enqueue` | `{ specs: JobSpec[] }` | `{ ids: string[]; rejected: { index: number; code: ErrorCode; message: string }[] }` |
| `jobs:cancel` | `{ ids: string[] }` | — |
| `jobs:retry` | `{ ids: string[] }` | `{ ids: string[] }` |
| `jobs:clearFinished` | `{ ids: string[] }` (finished jobs to forget; a screen names only its own) | — |
| `jobs:list` | — | `Job[]` |
| `engines:status` | — | `EngineStatus` |
| `engines:libreoffice:install` | — | — (progress by event) |
| `engines:libreoffice:cancelInstall` | — | — |
| `engines:libreoffice:decline` | — | — |
| `engines:libreoffice:remove` | — | — |
| `engines:libreoffice:setPath` | `{ path: string \| null }` | `EngineStatus` |
| `engines:libreoffice:choose` | — | `EngineStatus \| null` (file dialog, then as setPath; null if cancelled) |
| `engines:libreoffice:openDownloadPage` | — | — (opens LibreOffice's own download page, a fixed address, in the browser) |
| `settings:get` | — | `Settings` |
| `settings:set` | `Partial<Settings>` | `Settings` |
| `integration:status` | — | `{ supported: boolean; enabled: boolean; detail: string }` |
| `integration:set` | `{ enabled: boolean }` | same (saves the setting, then installs or removes) |
| `intake:ready` | — | — (the renderer can take files; held batches are sent) |
| `app:about` | — | `AboutInfo`: version, Electron and Chromium versions, ffmpeg version, the licences text (or null in a development build without `out/licenses.txt`) |
| `shell:showInFolder` | `{ path: string }` | — |
| `shell:openPath` | `{ path: string }` | — |

Events (main → renderer): `jobs:event` (`JobEvent`), `engines:event`
(`needed` | `install-progress` | `installed` | `install-failed`), `intake:files` (`InspectResult`),
`settings:changed` (`Settings`). The renderer's jobs store (`stores/jobs.ts`) applies
`jobs:event`s in batches 100 ms apart (main sends progress at most 10 times a second per job): one copy of the job map and one
notification per batch, so starting 1,000 jobs does not stall the window (E-CNV-15, U-RND-16).

```ts
export interface FileInfo {
  path: string; name: string; bytes: number;
  format: string | null;          // null = unsupported
  category: Category | null;
  note?: string;                  // 'content is PNG, extension says .jpg'
}
```

- `src/shared/ipc.ts` declares one `IpcInvokeMap` and one `IpcEventMap`; preload and main
  are both typed from them, so a channel cannot drift.
- The preload exposes `window.api` with one function per channel, plus
  `getPathForFile(file: File): string`, which wraps `webUtils.getPathForFile` (dropped
  `File` objects no longer carry a `path`). Names are derived from the channel: invoke
  channel `jobs:list` → `jobsList()`, `engines:libreoffice:setPath` → `enginesLibreofficeSetPath()`;
  event channel `jobs:event` → `onJobsEvent(listener)`, which returns an unsubscribe function.
- Main answers every invoke with `IpcResult` (`{ ok: true, value }` or
  `{ ok: false, error: { code, message } }`); the preload unwraps it and rejects with an
  `Error` carrying the message only: the context bridge does not pass a custom `name` on. A handler that throws something other than a
  `ConvertError` is logged and returned as `internal` with a generic message.
- Handlers are built by `createHandlers(deps)` in `src/main/handlers.ts` from injected
  services, and dispatched by `createDispatcher` in `src/main/ipc.ts`, so both can be tested
  without Electron. A request whose sender is not the main window's main frame is refused
  with code `forbidden` (U-IPC-07).
- Main validates every request with a guard from `src/shared/validate.ts` before acting. `shell:*` and
  `pdf:preview` accept only paths that are job outputs or inputs known to main.

## 15. Settings — `src/shared/settings.ts`, `src/main/settings-store.ts`

```ts
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  output: { mode: 'beside-source' } | { mode: 'folder'; folder: string };
  onConflict: 'rename' | 'overwrite' | 'skip';
  concurrency: { light: 'auto' | number; heavy: 1 | 2 };
  notifyOnFinish: boolean;
  libreoffice: { customPath: string | null; timeoutSeconds: number };
  integration: { contextMenu: boolean };
  updates: { autoCheck: boolean };  // default true (section 23)
  lastOptions: Record<string, Record<string, OptionValue>>;  // key: `${op}:${from}>${to}`
}
```

Stored as `<userData>/settings.json`: checked field by field on load (invalid or missing
fields fall back to defaults; unknown fields are dropped), written to a temporary file and
renamed, one save at a time so the last one wins. A file that is not valid JSON is renamed to
`settings.json.bad` and defaults are used. Ranges: `concurrency.light` is `'auto'` or 1–16,
`heavy` 1–2, `libreoffice.timeoutSeconds` 10–3600 (values outside are clamped).
`lastOptions` keeps the 200 most recently used routes. `settings:set` applies a partial
object; any invalid field rejects the whole update (`invalid-settings`), and success
broadcasts `settings:changed`. At `will-quit`, a save that has not finished is written again synchronously
(`saveNowIfPending`), so a change made just before quitting is not lost (it was, on Windows).

## 15a. Window and quitting

- Closing the window while jobs are active asks for confirmation (a native message box:
  "Stop and quit" / "Keep converting"). Confirming cancels every job, waits until running
  jobs have removed their staging folders (at most 5 s), then closes. `before-quit` (Cmd-Q,
  the app menu) goes through the same question.
- Closing the last window quits the app on every platform, macOS included: the queue lives
  with the window, and a hidden app with running jobs would be confusing.
- The default session denies every permission request except `clipboard-sanitized-write`,
  which the Details dialog's Copy button needs.
- A second launch focuses the existing window and hands over its files (section 16).

## 16. Intake and shell integration

### Intake — `src/main/intake.ts`

- `app.requestSingleInstanceLock()`; if it fails, quit (the first instance receives the arguments).
- Collect paths from `process.argv` (skip flags and the app path), from `second-instance` (registered
  before the lock is requested, because other launches hand over while the first is starting),
  and from macOS `open-file` (register in `will-finish-launching`).
- Focus the window with each batch of files.

### Shell integration — `src/main/shell-integration/`

```ts
interface ShellIntegration {
  status(): Promise<{ supported: boolean; enabled: boolean; detail: string }>;
  install(): Promise<void>;
  uninstall(): Promise<void>;
}
```

Installed on first run when `settings.integration.contextMenu` is true, re-installed when
the executable path changes, removed when the setting is turned off.

| OS | Install writes | Remove |
|---|---|---|
| Windows | `HKCU\Software\Classes\*\shell\Duckvert`: default value "Convert with Duckvert", `Icon`, `MultiSelectModel=Player`, `AppliesTo` = `System.FileExtension:=.png OR …` for every supported extension; sub-key `command` = `"<exe>" "%1"`. Written with `reg.exe` and argument arrays | Delete the key; the NSIS uninstaller deletes it too |
| macOS | `~/Library/Services/Convert with Duckvert.workflow` (an Automator Quick Action that receives files in Finder and runs `open -a '<Duckvert.app>' "$@"`, so a moved app is detected), generated in `shell-integration/macos.ts` | Delete the bundle |
| Linux | `~/.local/share/kio/servicemenus/duckvert.desktop` (Dolphin, KDE 6) and `~/.local/share/kservices5/ServiceMenus/duckvert.desktop` (Dolphin, KDE Frameworks 5), executable bit set; `~/.local/share/nautilus/scripts/Convert with Duckvert` (shell script reading `NAUTILUS_SCRIPT_SELECTED_FILE_PATHS`); `~/.local/share/nemo/actions/duckvert.nemo_action`. Each only if that file manager's folder exists | Delete the files |

"Open With" comes from `fileAssociations` in `electron-builder.yml` on macOS and Linux
(as an alternate handler, never the default; Windows: see below). For the AppImage, the executable path in the
generated files is `process.env.APPIMAGE`.

Settled at M7:

- Intake (`src/main/intake.ts`): flags are any argument starting with `-` (Chromium switches,
  macOS `-psn_…`); in a development run the first non-flag argument is the app path and is
  skipped. Paths are gathered until 300 ms pass without a new one, but at most 2 s after the
  first, then inspected once. Batches wait until the renderer calls `intake:ready`; a reload
  (`did-start-loading`) makes them wait again. Intake and the IPC handlers share one set of
  "paths the user gave us", so Show in folder works for files that came from the file manager.
  `intake:files` carries an `InspectResult` (files and the truncation flag). The renderer adds
  them to the Convert list and switches to Convert.
- The entry is added only by an installed (packaged) app; a development build reports
  "not supported" unless `DUCKVERT_TEST_SHELL=1`. Start-up compares what is on disk (or in the
  registry) with what this executable would write, and installs when they differ, so a moved
  app repairs its entry. Failures go into the status `detail`; start-up never fails on them.
- Linux: a file manager counts as present when `<data>/dolphin`, `<data>/kio` or
  `<data>/kservices5` (Dolphin, writing the KF6 and/or KF5 service menu), `<data>/nautilus` or
  `<data>/nemo` exists. The Nautilus script disables globbing and splits
  the selection on newlines only. Exec lines follow the desktop-entry quoting rules.
- Windows: `reg.exe` by full path; the NSIS uninstaller deletes the key
  (`resources/build/installer.nsh`). Windows gets no `fileAssociations`: electron-builder's
  NSIS association code writes the extension's default handler, which would make Duckvert the
  default app for those types. "Open With" on Windows is therefore not offered; the
  right-click entry covers the same need.

## 17. Renderer — `src/renderer/src/`

```
app.tsx                  layout: sidebar, screen, engine dialog host
screens/                 convert.tsx, compress.tsx, pdf-tools.tsx, settings.tsx
components/              batch (shared by Convert and Compress), drop-zone, file-row, target-select, option-form, job-row,
                         size-input, engine-dialog, reorder-list, virtual-list, icons, page-grid, page-thumbnail
stores/                  files.ts, jobs.ts, settings.ts, engines.ts   (built on lib/store.ts)
lib/                     api.ts (typed window.api), store.ts, messages.ts, routes.ts, format.ts
styles/                  tokens.css (colours, spacing, type), base.css, one CSS file per component
```

- `stores/jobs.ts` loads `jobs:list` once, then applies `jobs:event`.
- `lib/routes.ts` computes valid targets for a set of files from the descriptors.
- `option-form` renders any `OptionField[]`; there is no per-converter UI code. `size-input`
  takes a number with KB/MB/GB and offers 10, 25, 50, 100 MB.
- A row is a file before Start and a job after; `job-row` shows progress, output size,
  saved percentage, warnings and actions.
- Lists longer than 200 rows are virtualised.
- Merge keeps its files and their pages in one `MergeList` (`lib/merge-pages.ts`, pure functions). A
  file is one entry with `page: null` until the preview of its first page brings the page count, then
  its pages take that place. `mergeInputs` turns the list into job inputs; a file whose pages are all
  there and in order goes without `pages`.
- `page-grid` shows the pages as cards: drag and drop, and one Tab stop with arrow keys, Alt + arrows
  to move, Delete to remove; moves are announced. Cards are memoised and `content-visibility: auto`
  skips pictures out of view; 2,000 pages were tried and stay fluid.
- `page-thumbnail` asks for its picture once it has been in view for 100 ms, so that scrolling past
  pages does not queue them all; `lib/pdf-previews.ts` keeps the last 1,000.
- `drop-zone` reacts only to dragged files, not to rows or pages being moved.
- Theme follows `settings.theme` via a class on `<html>`; colours are CSS variables in `styles/tokens.css`.
- Dialogs use `<dialog>`, dropdowns use `<select>`, menus and tooltips use the Popover API. No component library.
- All user-facing strings live in `lib/messages.ts`.

## 18. Errors and logging

- Runners throw `ConvertError(code, message)`. Engine stderr goes through `ctx.log`.
- `lib/spawn.ts` maps common engine failures to codes: "No space left on device" →
  `disk-full`; "Permission denied", "Operation not permitted", `EACCES`/`EPERM` →
  `permission-denied`; "Invalid data found when processing input", "moov atom not found", and
  "Invalid argument" after "Error opening input" → `input-corrupt`; "Unknown encoder" /
  "Encoder not found" → `engine-failed`. A missing executable (ENOENT, EACCES, ENOTDIR at
  spawn) is `engine-missing`. stderr is split on `\n`, `\r\n` and lone `\r` (ffmpeg redraws
  with `\r`); lines are capped at 4,096 characters and the last 200 are kept.
- File-system errors in main map the same way (`src/main/queue/errors.ts`): `ENOSPC` →
  `disk-full`; `EACCES`/`EPERM`/`EROFS` → `permission-denied`; a missing output folder →
  `permission-denied` with a message saying the folder is gone.
- The worker loop turns `ENOSPC` and `EDQUOT` from a runner's own writes (`node:fs`) into
  `disk-full`, so runners do not map them one by one.
- sharp errors: "pixel limit" → `too-large`; a missing, unreadable or locked file (`ENOENT`,
  `EACCES`, `EPERM`, `EBUSY`) → `input-unreadable`; anything else → `input-corrupt`. Images over
  16,383 × 16,383 pixels are refused from their header.
- The `image` and `pdf-from-images` runners read an input file with `readFile` and give sharp
  the bytes, never the path. On Windows libvips cannot open paths over 260 characters, reports a
  file locked by another program as undecodable, and its operation cache can keep a file open so
  it cannot be deleted. Node's `fs` handles all three.
- Main logs to `<userData>/logs/main.log` with the local logger (5 MB, one rotation). File
  paths are logged; file contents never are.
- The renderer shows the message for the code and offers the log under "Details", with a copy button.

## 19. Security checklist

Verified by a unit test over the window options (`src/main/window-options.ts`) and by review.
Beyond the list, the main window also sets `webviewTag: false`, `allowRunningInsecureContent: false`,
denies every permission request on the default session, and prevents `will-attach-webview`.

- [ ] `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`
- [ ] CSP meta tag: `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'`
- [ ] `setWindowOpenHandler` denies all; `will-navigate` is prevented
- [ ] Preload exposes only `window.api`
- [ ] Every IPC handler validates its payload with a guard function
- [ ] No `shell: true`, no command strings, anywhere
- [ ] ffmpeg always gets `-protocol_whitelist file,pipe` and absolute paths
- [ ] Print window: scripts off, no preload, network blocked
- [ ] Fuses: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar` on, `EnableEmbeddedAsarIntegrityValidation` on (Electron checks asar integrity on macOS and Windows only; on Linux this fuse has no effect). Also `EnableCookieEncryption` on, `LoadBrowserProcessSpecificV8Snapshot` off. `GrantFileProtocolExtraPrivileges` stays on (Electron's default): with it off, the packaged app cannot load its own `file://…/app.asar/out/renderer/index.html` (ERR_FILE_NOT_FOUND)
- [ ] Downloads only from URLs in `engines.lock.json`, verified by SHA-256, and update files only when listed in a `SHA256SUMS` signed with the release key (section 23)

## 20. Testing

Summary only. The complete list of required tests, helpers, fixtures, budgets and test
hooks is in [TESTING.md](TESTING.md).

| Level | Tool | Covers |
|---|---|---|
| Unit | `node:test` | Registry uniqueness, option validation, naming and collisions, size-target arithmetic, ffmpeg argument builders, progress parser, data shape rules, CSV parser, ZIP reader and writer, XLSX reader and writer, format signatures, validators, `ar` reader, ICO writer, import-boundary rules |
| Integration | `node:test`, real engines | One test per route: convert a fixture, assert the output's detected format and key properties (dimensions, duration ± 0.2 s, page count, parsed data equality). Max-size tests assert `bytes ≤ maxBytes`. LibreOffice tests skip with a visible notice when it is absent |
| End to end | Playwright | Launch, add a file, convert, see "done", output exists; cancel a video job; engine-missing dialog (LibreOffice path forced to missing) |
| Packaged | `node:test` | The app built by electron-builder: starts, fuses, bundled engines (TESTING.md section 13) |

End-to-end tests run against the unpackaged build in `out/` with the stock Electron binary.
Playwright drives Electron through the Node inspector, which the packaged app's
`EnableNodeCliInspectArguments` fuse switches off, so the packaged app is tested without
Playwright: K-01 starts it with `DUCKVERT_USER_DATA` and reads the start-up line
(`Duckvert <version> starting`, `"packaged":true`) from `logs/main.log`; K-05 reads the fuse
wire back from the binary with `tests/helpers/fuses.ts`. Tests that need to convert inside a
packaged app (K-02) run against a second package in `dist/e2e`, built with the same
configuration except `electronFuses.enableNodeCliInspectArguments=true`.

Test hooks (environment variables, read only in `src/main/test-hooks.ts`):

| Variable | Effect | Honoured in |
|---|---|---|
| `DUCKVERT_USER_DATA=<dir>` | Use this folder for settings, logs, engines, journal | All builds |
| `DUCKVERT_TEST_LO=missing` or `=<path>` | Make LibreOffice lookup report "not found", or use this binary | Unpackaged builds only |
| `DUCKVERT_TEST_LOCK=<file>` | Use this file in place of `engines.lock.json` | Unpackaged builds only |
| `DUCKVERT_TEST_SHELL=1` | Add the right-click entry from an unpackaged build (normally only the installed app does) | Unpackaged builds only |
| Manual | Checklist in ROADMAP.md, M8 | Installers, right-click entry, LibreOffice download on a clean machine, each OS |

Fixtures are generated by `scripts/make-fixtures.mjs` (ffmpeg test sources, sharp-generated
images, small text files) and kept under 100 KB each. Office fixtures are small hand-made
files committed to the repository.

## 21. Packaging and CI

`electron-builder.yml`:

- `appId: app.duckvert.desktop`, `productName: Duckvert`, package name `duckvert`, packed in an asar (the default)
- `asarUnpack`: `node_modules/sharp/**`, `node_modules/@img/**`
- `extraResources`: `resources/bin/${platform}-${arch}` → `ffmpeg` (the stamp file is excluded).
  Linux also ships sharp's WebAssembly build: `out/sharp-wasm` (staged by
  `scripts/stage-sharp-wasm.mjs`: `@img/sharp-wasm32`, `@emnapi/runtime`, `tslib`) →
  `sharp-wasm/node_modules`. `files` keeps `out/sharp-wasm`, `@img/sharp-wasm32` and `@emnapi`
  out of the archive on every platform (elsewhere sharp's native build loads). The worker puts
  `sharp-wasm/node_modules` on its module path (`NODE_PATH` + `Module._initPaths()`).
- `publish: null` (electron-builder writes no update metadata; Duckvert's own updater reads the GitHub release, section 23)
- `fileAssociations` (macOS and Linux, defined once under `linux` and reused): every readable
  format, `role: Viewer`, `rank: Alternate`; none on Windows (section 16). P-PKG-01 keeps the
  list equal to the catalogue.
- `compression: maximum`: with the default the AppImage was 231 MB, over the 200 MB budget
  (K-07); with xz it is 175 MB (deb and rpm smaller).
- `files` leaves out `@img/sharp-linux-x64` and `@img/sharp-libvips-linux-x64`: on Linux the
  worker always loads sharp's WebAssembly build, so the native binaries (18 MB) never load.
- Icon: `resources/build/icon.png` (1024 px), rendered from `icon.svg` by
  `scripts/make-icon.mjs`; electron-builder derives each platform's icon from it.
- Third-party licences: `scripts/licenses.mjs` (run by `npm run build`) walks the production
  dependency tree from `package.json` (plus sharp's WebAssembly build on Linux) and writes
  every package's licence text, ffmpeg's GPL text with its pinned source (falling back to the
  repository `LICENSE` when the platform ffmpeg archive omits a `LICENSE.txt`, as on macOS), and
  notes for Electron/Chromium and LibreOffice to `out/licenses.txt`. Settings → About shows it
  (`app:about`).
- Linux: `executableName: duckvert`, `AppImage`, `rpm`, `deb`, category `Utility`. `ci` packages only the AppImage, the one Linux file a release publishes; `npm run dist` and the `release` workflow build all three
- Release file names (`artifactName`): `Duckvert-<version>-x64.exe`, `Duckvert-<version>-x86_64.AppImage` (electron-builder writes `x86_64` for an AppImage's x64), `Duckvert-<version>-arm64.dmg`; the rpm and deb keep electron-builder's defaults. P-PKG-03 checks that the release workflow publishes these names
- Windows: `nsis` for `x64` only, per-user (the default), `oneClick: false`; `installer.nsh` removes the context-menu key on uninstall
- macOS: `dmg`, `arm64`, `Duckvert.app` (`Contents/MacOS/Duckvert`), ad-hoc signature (`identity: "-"`), hardened runtime off (176 MB `.dmg`). electron-builder skips signing in pull request builds unless `CSC_FOR_PULL_REQUEST` is set; `ci` sets it, because this signature needs no secret and `K-12` checks it
- `electronFuses` set to the values in section 19

CI (GitHub Actions), matrix `ubuntu-latest`, `windows-latest`, `macos-latest` (arm64):

To chase a failure on one OS, `try` (by hand only, read-only token) runs named test files there:
`npm ci`, fixtures, LibreOffice if asked, then `scripts/try-tests.mjs`, which uses Playwright for
`tests/e2e` (after a build) and `node --test` for the rest, as many times as asked.

| Workflow | Trigger | Steps |
|---|---|---|
| `ci` | push to `main`, pull requests, or by hand (`workflow_dispatch`); token is read-only (`contents: read`); a newer push cancels the older run | on Linux, lift Ubuntu 24.04's AppArmor block on unprivileged user namespaces (`sysctl kernel.apparmor_restrict_unprivileged_userns=0`) so Electron starts with its normal sandbox, install LibreOffice from the runner's package manager, `npm ci` (fetches ffmpeg; cached by lock-file hash), lint, typecheck, unit, fixtures, integration, build, e2e (under `xvfb-run` on Linux), `npm run dist`, packaged-app tests (`K-01..12`). A parallel `libreoffice-install` job runs `tests/slow/libreoffice.slow.test.ts` on clean `ubuntu-latest` and `windows-latest` runners without system LibreOffice |
| `release` | push of a `v*` tag, or by hand (`workflow_dispatch`) | fail unless `ci` has passed for this commit (so its lint, typecheck, unit and integration tests are not run again); build job (read-only token): on a tag, fail unless the tag is `v` + the `package.json` version; `npm run dist`, packaged-app tests, upload installers as artifacts. Publish job, tags only, the only job with `contents: write`: take `Duckvert-<version>-x64.exe`, `-x86_64.AppImage` and `-arm64.dmg` from the three builds, fetch and verify the pinned FFmpeg Corresponding Source tarballs (`scripts/fetch-ffmpeg-sources.mjs`, GPL-3.0 section 6), write `SHA256SUMS`, sign it with the `UPDATE_SIGNING_KEY` secret into `SHA256SUMS.sig` (`scripts/sign-checksums.mjs`, which also checks the signature against the public key in `src/main/update/release.ts` and fails the release on a mismatch), and `gh release create` (title `Duckvert <version>`, GitHub's generated notes after a note on unsigned builds and FFmpeg source tarballs, pre-release when the tag has a `-`). A re-run uploads to the existing release with `--clobber`. A manual run only keeps the artifacts |

`ci` starts with a `scope` job (`scripts/ci-scope.mjs`) that skips the matrix for prose-only
changes and the LibreOffice download when nothing it depends on changed (TESTING.md section 15).
`ci` and `try` share `.github/actions/setup` (Node and the engine cache); `release` does not, so
that it never takes engines from a cache.

## 22. Confirm by running

These came from documentation and memory. Each must be tried on the real platform in the
milestone named, and this file corrected if reality differs.

Confirmed (removed from the table below):

- M0, Linux: electron-vite 6 builds the worker as a second entry of the main build
  (`out/main/worker.js`); the preload must be forced to CommonJS (`index.cjs`) because the
  package is `"type": "module"` and a sandboxed preload cannot be an ES module.
- M0, Linux: electron-builder 26 flips fuses through `electronFuses` (it runs
  `@electron/fuses`, already one of its own dependencies); K-05 reads them back.
- M0, Linux: `node --test` runs the TypeScript sources and tests directly (Node 24 type stripping).
- M0: a pinned, hash-published darwin-arm64 ffmpeg build exists (see section 10).
- M3, Fedora 45: the official deb tarball, unpacked with the built-in `ar` reader and the
  system `tar`, runs headless without extra system packages; download, verify, unpack and
  self-test took 53 s (`tests/slow/libreoffice.slow.test.ts`).
- M3: `writer_pdf_import` (PDF → DOCX) and the PDF/A option string work with 26.8.3.1.
- M3: `@hyzyla/pdfium` 3 exposes `page.getText()`; no pdf.js needed for `pdf-to-text`.
- M1, Linux: **refuted** — sharp's native build cannot run inside Electron on Linux. Any
  Electron process links the system GLib and leaks its symbols; sharp's prebuilt libvips
  carries its own GLib, and the worker segfaults on the first conversion (exit 139). This is
  electron/electron#46323, closed as something Electron cannot fix on its side. Loading the module with
  `RTLD_DEEPBIND` turns the crash into an allocator clash (`free(): invalid size`), because
  Electron replaces `malloc`. **Fallback used:** `src/worker/native-hook.ts` makes the worker
  refuse `@img/sharp-linux-*`, and sharp falls back to its own WebAssembly build,
  `@img/sharp-wasm32` (listed in `optionalDependencies` since 2026-12-17, see section 1). It reads and writes every format the app needs (libvips 8.18,
  libheif with AV1, resvg for SVG). The whole image suite passes on it
  (`npm run test:integration:wasm`). It is slower than native; a batch of 1,000 small PNGs
  still converts in seconds. Windows and macOS keep the native build. The user approved this
  fallback on 2026-11-28.
- M8, Linux, with a real iPhone 17 Pro Max photo (4032 × 3024, 48 HEVC tiles of 512 px in a
  "Tile Grid" stream group, plus smaller grids for the thumbnail and gain map): the bundled
  ffmpeg 9.0 decodes it, but **only through its default stream selection**, which inserts an
  `xstack` filter for the grid and applies the rotation (the output is 3024 × 4032). With
  `-map 0:v:0` it returned the first 512 × 512 tile, and mapping the group (`-map 0:g:0`)
  selects the tiles as separate streams. The HEIC bridge (`src/converters/lib/bridge.ts`)
  therefore leaves out `-map` for HEIC and drops audio, subtitle and data streams instead.
  No decoder package is needed. I-IMG-16 repeats the check with a synthetic tiled HEIC.

- M8, macOS arm64 (Apple Silicon):
  - Native `sharp` works inside `utilityProcess` in both development and packaged (`asarUnpack`)
    builds (`K-02` passes).
  - The darwin-arm64 ffmpeg 9.1 build (Martin Riedl) passes `codesign --verify`, runs on arm64,
    and lists all required encoders (`X-ALL-02`, `X-MAC-02`). Note: FFmpeg 9.1 stalls when
    `-shortest` is combined with a sparse subtitle input (avoided in `scripts/make-fixtures.mjs`).
  - The official LibreOffice 26.8.3.1 macOS arm64 DMG (300,731,117 bytes) downloads, verifies,
    mounts via `hdiutil` without an interactive licence prompt, copies cleanly via `ditto`,
    detaches, and runs headless with no quarantine attribute (`tests/slow/libreoffice.slow.test.ts`,
    `E-ENG-01..07`, `I-OFF-*`, `S-16`).
  - The generated `.workflow` Quick Action passes `plutil -lint` (`X-MAC-04`) and runs in macOS
    `automator`, delivering multiple paths (including spaces and `$`) via `"$@"`.

| Claim | Milestone |
|---|---|
| `AppliesTo` and `MultiSelectModel=Player` behave as described for a `HKCU\…\*\shell` verb | M7 |
| A generated `.workflow` bundle is picked up by Finder without opening Automator (confirmed with `plutil -lint` and `automator`; Finder UI click not yet tried by hand) | M7 |
| KDE Plasma 6 and KF5 service-menu locations and the executable-bit requirement | M7 |

## 23. Updates — `src/main/update/`, `src/shared/update.ts`

The app finds, downloads, verifies and installs new releases itself. No package is used
(section 1): GitHub's release API through `fetch`, the LibreOffice downloader for the file, and
`node:crypto` for the signature.

**Finding.** `updater.ts` asks `https://api.github.com/repos/moeMohammad/duckvert/releases/latest`
(`release.ts`, headers `Accept: application/vnd.github+json` and `User-Agent: Duckvert-updater`,
no credentials, no cookies). That endpoint never returns drafts or pre-releases, and
`parseRelease` drops them too. A release is newer when its tag compares greater than the running
version by semantic versioning (`compareVersions`; a pre-release sorts before its release).
Automatic checks run 10 s after start-up and then every 6 hours, only in a packaged build and
only while `settings.updates.autoCheck` is on (default on). "Check now" in Settings asks at
once. A failed check is shown in Settings only, never as an alert.

**What can install itself** (`platform-update.ts`, `detectInstall`):

| Install | Detected by | Release file | How it is replaced |
|---|---|---|---|
| Windows, NSIS | `Uninstall Duckvert.exe` beside the program | `Duckvert-<v>-x64.exe` | Saved in `<userData>/updates/`, started detached with `/S --updated --force-run` (`spawnDetached` in `spawn.ts`); the app quits; the installer closes it if needed, installs per user and starts the new version |
| macOS app bundle | `…/X.app/Contents/MacOS/…`, not under `/Volumes/` or App Translocation, parent folder writable | `Duckvert-<v>-arm64.dmg` | Saved in `<userData>/updates/`; the bundle is copied out of the mounted dmg (`extractMac` with the app's name) into `.duckvert-update-XXXX/` beside the running bundle; the running bundle is renamed into that folder and the new `Duckvert.app` renamed to the running bundle's path (so a renamed bundle keeps its name); `app.relaunch()` and quit. If the second rename fails, the old bundle is renamed back. The next start removes `.duckvert-update-*` folders |
| Linux AppImage | `APPIMAGE` set and its folder writable | `Duckvert-<v>-x86_64.AppImage` | Downloaded beside it as `.<name>`, made executable, renamed over the old file (the running copy keeps its mounted image); quit, and start the AppImage from the `quit` event after releasing the single-instance lock. Not `app.relaunch`: inside an AppImage it closes the app and starts nothing, so copies up to 0.1.5 update themselves but have to be opened again by hand |
| Anything else | | | The alert offers the release page, with the reason (package manager, read-only folder, disk image, development build) |

Files left in `<userData>/updates/` are removed at start-up; the downloader creates the folder.

**Verifying.** The publish job of `release.yml` writes `SHA256SUMS` (`sha256sum` of the three
installers) and signs it with Ed25519 into `SHA256SUMS.sig` (base64). Before downloading, the
updater fetches both (64 KiB and 1 KiB limits), checks the signature against `UPDATE_PUBLIC_KEY`
(base64 SPKI DER in `release.ts`) and takes the installer's SHA-256 from the list. The download
(`engines/libreoffice/download.ts`) is checked against that hash and the size the release API
gave before it gets its final name; a mismatch deletes it. Integrity therefore rests on the
key, not on TLS, GitHub's storage or redirects. The private key is the repository secret
`UPDATE_SIGNING_KEY` (PKCS#8 PEM); keep a backup outside the repository. A lost key means
installed copies can no longer verify updates: a new key has to reach them in a release they
install by hand.

**State and IPC.** `UpdateStatus` (`src/shared/update.ts`): `state` (`idle`, `checking`,
`up-to-date`, `available`, `downloading`, `installing`, `error`), `current`, `latest`, `pageUrl`,
`progress`, `canInstall`, `detail`, `checkedAt`. Channels: `update:status`, `update:check`,
`update:install` (refused with a message while conversions run, or when nothing can be
installed; `detail` holds the message, which the banner and Settings show. `busy()` is asked
again after the download, and on macOS after the copy, because conversions can start meanwhile),
`update:openPage` (opens only this repository's release pages), and the event
`update:event`. The renderer shows the banner (`components/update-banner.tsx`) for `available`,
`downloading`, `installing` and a failed install, and the Updates section in Settings.

**Test hooks.** `DUCKVERT_TEST_UPDATE_URL` and `DUCKVERT_TEST_UPDATE_KEY` point an unpackaged
build at a local release server with a test key (`http:` allowed); a packaged build ignores
them (P-HOOK-01). Tests: U-UPD-01..09, I-UPD-01..02, E-UPD-01..02.

