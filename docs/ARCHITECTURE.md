# Architecture

How the app is put together and why. Exact types, file paths and algorithms are in
[IMPLEMENTATION.md](IMPLEMENTATION.md).

## 1. Processes

```
┌────────────────────────── Electron app ───────────────────────────┐
│                                                                    │
│  Renderer (sandboxed)          Main process                        │
│  React UI                      window, IPC, settings               │
│  no Node access   ◄─ IPC ─►    job queue and worker pool           │
│        ▲                       engine manager (ffmpeg, LibreOffice)│
│        │ preload bridge        shell integration, file intake      │
│        │ (window.api)          print-to-PDF host window            │
│                                     │                              │
│                                     │ utilityProcess messages      │
│                                     ▼                              │
│                        Workers (one per running job)               │
│                        converter runners                           │
│                        sharp, pdf-lib, pdfium, data parsers        │
│                                     │ spawn                        │
│                                     ▼                              │
│                        ffmpeg / ffprobe / soffice                  │
└────────────────────────────────────────────────────────────────────┘
```

| Process | Does | Never does |
|---|---|---|
| Renderer | Shows UI, holds view state, asks main to do things | Touch the file system, spawn processes, import Node modules |
| Preload | Exposes a fixed, typed `window.api` | Expose `ipcRenderer` or any general-purpose function |
| Main | Owns the queue, settings, engines and OS integration | Run conversions itself |
| Worker | Runs exactly one job at a time | Talk to the renderer, read settings, write outside its staging folder |

**Why workers.** pdf-lib, the data parsers and Markdown rendering are synchronous
JavaScript; running them in main would freeze the window. A worker can also be killed at
any moment, which makes cancel reliable and contains crashes in native code (sharp, pdfium)
to one job.

## 2. Converters

A converter is a plug-in with two halves:

- a **descriptor** — pure data and pure functions: which routes it handles, in which lane,
  which options each route takes, whether it needs LibreOffice. Imported by main and by the
  renderer. It imports nothing from Node or Electron.
- a **runner** — the code that performs the conversion. Imported only by the worker.

Main resolves a job to a converter through a registry built from the descriptors. The
renderer builds target lists and option forms from the same descriptors. Adding a format
means adding a route to a descriptor and code to a runner; the UI needs no change.

A route is `(op, from, to)` with an arity: one-to-one, many-to-one (merge), or one-to-many
(split, PDF → images). Each triple belongs to exactly one converter; a test enforces this.

## 3. Life of a job

```
renderer                main                          worker            engine
   │ jobs:enqueue ──────► validate spec and options
   │                      resolve converter
   │                      engine present? ──no──► status waiting-engine, ask renderer
   │                      put in lane queue
   │ ◄── jobs:event ───── status running
   │                      create staging folder
   │                      send run ──────────────────► runner.run()
   │                                                    spawn ─────────► ffmpeg …
   │ ◄── jobs:event ───── progress ◄──────────────────  progress
   │                      result  ◄───────────────────  outputs in staging
   │                      commit: pick final names, move files, remove staging
   │ ◄── jobs:event ───── status done, outputs, warnings
```

Rules that hold at every step:

- The source is opened read-only.
- The runner writes only inside the staging folder. Main alone decides final names and moves files.
- Final files appear by rename, so a file with its final name is always complete.
- On failure or cancel, main deletes the staging folder.

**Staging location.** The staging folder is created inside the destination folder
(`.duckvert-partial-<jobId>`), not in the OS temp folder. The move is then a rename on
the same file system: instant, atomic, and no second copy of a multi-gigabyte video. On
Fedora, `/tmp` is in RAM, so staging there would put the whole output in memory. Main
keeps a journal of live staging folders and removes leftovers at next start.

## 4. Queue and lanes

Jobs wait in one of three lanes, each with its own limit:

| Lane | Work | Default limit | Reason |
|---|---|---|---|
| `heavy` | Video encoding, GIF | 1 | ffmpeg already uses every core |
| `light` | Images, audio, PDF, data, and markup routes that do not use LibreOffice | half the cores, between 1 and 4 | Short, mostly single-threaded jobs |
| `office` | Any route that runs LibreOffice: Office documents, anything → DOCX | 1 | One LibreOffice instance per profile; conversions are serial |

The pictures of pages in Merge are not jobs: they run in one extra worker outside the lanes, so
they never hold up a conversion and a bad PDF cannot take the window down.

Each running job has its own worker process. Idle workers are reused for the next job in
the lane and exit after 60 seconds idle.

**Cancel.** Main asks the worker to cancel. The worker kills the engine's whole process
tree and exits. If it has not exited after 2 seconds, main force-kills the worker and any
engine process IDs it reported.

## 5. Engines

| Engine | Shipped | Used for |
|---|---|---|
| sharp (libvips) | npm native module, unpacked from the app archive; on Linux its WebAssembly build (native sharp crashes inside Electron on Linux) | Raster images |
| ffmpeg, ffprobe | Static binaries in `resources/bin` | Video, audio, GIF, BMP and ICO bridging |
| pdf-lib (`@cantoo/pdf-lib`) | JavaScript | Build, merge, split and rewrite PDFs |
| pdfium (`@hyzyla/pdfium`) | WebAssembly | Render PDF pages, extract text |
| Chromium (Electron itself) | — | HTML and Markdown → PDF |
| LibreOffice | Not shipped: found on the machine or downloaded on demand | Office documents |

### LibreOffice

Main owns a small engine manager:

1. **Locate** — a path from Settings, then the app's private copy, then standard install
   locations. A candidate is accepted only if `soffice --version` answers.
2. **Install on demand** — when a job needs it and nothing is found, the job waits and the
   renderer shows the dialog. On confirmation main downloads the official package for the
   platform, verifies it against a SHA-256 shipped with the app, unpacks it into the app's
   data folder without admin rights, runs a self-test, and releases the waiting jobs.
   The self-test allows extra time for the first launch of the unpacked copy. The install
   cancellation signal covers both the version check and the test conversion.
3. **Run** — always with a private profile folder, so the app's LibreOffice never collides
   with one the user has open, and with its network access sent to a dead end (section 7).

The download and the update check (section 7) are the app's only network use. (The engine dialog can also open LibreOffice's
own download page in the user's browser, a fixed address; the app itself fetches nothing.) Version, URL, size and hash per platform live
in a lock file in the repository, so the app can only fetch what was reviewed.

### HTML to PDF

Printing to PDF needs a browser window, which only main can create. Workers call a host
service in main over the worker channel. Main loads the HTML in a hidden window with
scripts off, no preload, a separate session and every non-local request blocked, then
prints it. Markdown, HTML and CSV → PDF all use it.

## 6. Getting files into the app

All entry points end in the same function in main, which inspects the paths and sends a
file list to the renderer:

- drag and drop and the file picker (renderer → main)
- command-line arguments at launch
- a second launch while running: the single-instance lock forwards its arguments to the first instance
- macOS `open-file` events
- the file manager's right-click entry, which is one of the launch paths above

Windows starts one process per selected file, so arguments from second launches are
collected until 300 ms pass without a new one (at most 2 s) before being delivered as one
batch. Batches wait until the window is ready to take them.

## 7. Security model

The app handles untrusted files with powerful native tools, so:

- The renderer is sandboxed with context isolation, no Node integration, a strict content
  security policy, and navigation and new windows denied.
- IPC payloads are validated in main. Paths the renderer may ask main to open or reveal
  are limited to paths main itself produced or received from the user.
- Engines are started with argument arrays, never through a shell, so file names are
  never interpreted. Paths passed to engines are absolute. Every process, including the few
  main starts itself (LibreOffice detection, `msiexec`, `reg.exe`), goes through the one
  module `converters/lib/spawn.ts`.
- ffmpeg is restricted to local-file protocols, so a crafted playlist cannot make it fetch URLs.
- LibreOffice fetches remote stylesheets, images and frames while opening a document (seen
  with 26.8 on an HTML file). Its profile points its internet settings at a closed loopback
  port, re-applied before every use, so those fetches fail without leaving the machine.
- Untrusted HTML renders in a locked-down window (section 5).
- Electron fuses disable running the app as plain Node and loading code from outside the app archive.
- The LibreOffice download is pinned by hash.
- Updates: main asks GitHub's release API for the latest release and, on the user's word,
  downloads the installer for this system. It is installed only if its SHA-256 is in the
  release's `SHA256SUMS` and that file's Ed25519 signature matches the public key compiled into
  the app. The private key exists only as a secret of the release workflow, so neither TLS nor
  GitHub storage is trusted for integrity. No credentials or cookies are sent.

## 8. State

| State | Lives in | Persisted |
|---|---|---|
| File list, selected targets, option forms; the Compress settings and PDF tools lists | Renderer stores (kept while switching screens) | No |
| Jobs and their progress | Main (source of truth), mirrored to the renderer by events | No — the queue is per session |
| Settings, last-used options per route | Main, `settings.json` in the app's data folder | Yes |
| Staging journal | Main, app's data folder | Yes |
| LibreOffice private copy | App's data folder, `engines/` | Yes |

The renderer can reload at any time and rebuild from `jobs:list` and `settings:get`.

## 9. Decisions and their reasons

| Decision | Reason | Cost accepted |
|---|---|---|
| Workers are `utilityProcess` children, one per running job | Hard cancel, crash isolation, responsive UI | About 50 ms start-up per worker, reduced by reuse; a converter's libraries load with its first job |
| Descriptor and runner split | UI and queue know every route without loading native code | Two files per converter |
| Stage in the destination folder | Atomic rename, no double disk use, no RAM-backed temp | A hidden folder exists in the user's folder while a job runs |
| LibreOffice not bundled | Keeps installers near 150 MB instead of 500 MB or more | First Office conversion on a clean machine needs a download |
| LibreOffice pinned by hash in the repo | The app cannot be tricked into running an altered download | The pinned version must be bumped by hand |
| Own PDF image recompression instead of Ghostscript | No AGPL engine to ship, no extra binary | Weaker compression on unusual image encodings |
| pdfium as WebAssembly | Same build on all platforms, permissive licence | Slower than native rendering |
| No multi-step conversion graph in v1 | Predictable quality and options per route | A few chains (for example PPTX → images) are missing |
| Few third-party packages (8 shipped) | Smaller attack surface, nothing to go unmaintained underneath the app, full control of behaviour | More code to write and test in-house: CSV parser, validators, UI components, logger |
| Own updater (signed checksums, per-OS install) instead of electron-updater | No new package; the signature check is a few lines of `node:crypto`; works for unsigned builds, where electron-updater's code-signature checks would not apply | Per-OS install code to own (NSIS re-run, macOS bundle swap, AppImage swap); rpm and deb copies update by hand |
| Own XLSX and ZIP code instead of a spreadsheet package | No package with many transitive dependencies; XLSX data routes work without LibreOffice and keep cell types | About 600 lines to own and test; values only, no formatting (XLSX-LIBRARY.md) |
| npm, not pnpm | Flat `node_modules` avoids native-module packaging problems with electron-builder | Slower installs |
