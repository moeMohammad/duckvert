# Test Plan

Every test an agent must write so that Duckvert works on all three platforms without
surprises. Each test has an ID. When a test is written, it carries its ID in its name
(`test('U-NAM-03 adds (1) when the name is taken', …)`), so coverage of this plan can be
checked by searching for IDs.

If a behaviour changes, change the test and this file in the same change. If a bug is
found, first add a test here and in code that fails because of it, then fix it.

Contents:

1. [Levels and tools](#1-levels-and-tools)
2. [Rules for every test](#2-rules-for-every-test)
3. [Designing code so it can be tested](#3-designing-code-so-it-can-be-tested)
4. [Helpers](#4-helpers)
5. [Fixtures](#5-fixtures)
6. [Unit tests](#6-unit-tests)
7. [Integration tests: converters with real engines](#7-integration-tests-converters-with-real-engines)
8. [Integration tests: pipeline](#8-integration-tests-pipeline)
9. [End-to-end tests](#9-end-to-end-tests)
10. [Security tests](#10-security-tests)
11. [Performance and robustness tests](#11-performance-and-robustness-tests)
12. [Platform-specific tests](#12-platform-specific-tests)
13. [Packaged-app tests](#13-packaged-app-tests)
14. [Manual checks](#14-manual-checks)
15. [CI and flaky tests](#15-ci-and-flaky-tests)

## 1. Levels and tools

| Level | Tool | Runs | Location | Command |
|---|---|---|---|---|
| Unit | `node:test`, `node:assert/strict` | Pure logic, no engines, no Electron, no network | Beside the source: `*.test.ts` | `npm test` |
| Integration | `node:test` | Real ffmpeg, sharp, pdfium, LibreOffice; real files in temp folders | `tests/integration/` | `npm run test:integration` |
| End-to-end | `@playwright/test`, Electron mode | The built app, driven through its window | `tests/e2e/` | `npm run test:e2e` |
| Slow | `node:test`, tagged `[slow]` | Real LibreOffice download and install, large files, soak runs | `tests/slow/` | `npm run test:slow` |
| Policy | `node:test` | Repository rules: dependencies, imports, security settings | `tests/policy/` | part of `npm test` |
| Manual | Checklist | What cannot be automated | Section 14 | — |

No other test packages. No DOM-emulation package: renderer logic is tested as pure
functions (unit), and rendered behaviour through the real app (end-to-end).

## 2. Rules for every test

1. **Check the result, not the exit code.** A conversion test opens the output and inspects
   it: detected format, dimensions, duration, page count, parsed content.
2. **Isolated files.** Each test creates its own folder with `tempDir()` and removes it
   afterwards. Never write into the repository, the home folder or a shared path.
3. **No network.** Tests that need HTTP use the local test server (section 4). Only `[slow]`
   tests may reach the internet, and only the URLs in `engines.lock.json`.
4. **No real time.** Use `mock.timers` from `node:test` for debounce, throttle, idle and
   timeout logic. A test that sleeps to wait for something is wrong.
5. **Deterministic.** Random input uses the seeded generator in the helpers, with the seed
   in the test name, so a failure can be replayed.
6. **Platform-neutral.** Build paths with `node:path`. Compare paths after normalising.
   A test that only makes sense on one OS says so with `{ skip: process.platform !== '…' }`.
7. **Skips are visible.** A test that cannot run (LibreOffice absent) is skipped with a
   reason, never silently passed. In CI a missing LibreOffice is a failure, not a skip
   (section 15).
8. **One behaviour per test.** A failure message should say what broke without reading the test.
9. **Time limits.** Unit test: 2 s. Integration: 60 s (video: 120 s). End-to-end: 90 s.
10. **Tolerances are stated.** Duration ± 0.2 s, size limits `≤ maxBytes` exactly, image
    similarity by mean absolute pixel difference with the threshold written in the test.

## 3. Designing code so it can be tested

These are requirements on the application code, checked in review.

- Logic in `src/main` takes what it needs as parameters: folders (`userDataDir`),
  a `spawn` function, a `fetch` function, the platform string. Only `src/main/index.ts` and
  `ipc.ts` read them from Electron. Time is `Date.now` and `setTimeout`, which tests replace
  with `mock.timers`; the logger and the updater take a `now` instead. This lets `node:test` exercise the queue, staging,
  engine manager, intake and shell integration without starting Electron.
- Every argument list for an engine is built by a pure function that returns `string[]`,
  separate from the code that runs it.
- Platform branches take `platform` as an argument, so all three variants are tested on any OS.
- Renderer components contain no logic beyond wiring. Target lists, option visibility,
  size parsing, text formatting and store updates live in `renderer/src/lib` and `stores`
  as plain functions.

Test hooks in the app (environment variables):

| Variable | Effect | Honoured in |
|---|---|---|
| `DUCKVERT_USER_DATA=<dir>` | Use this folder for settings, logs, engines, journal | All builds |
| `DUCKVERT_TEST_LO=missing` or `=<path>` | Hide LibreOffice installed on the system (a path chosen in the app and a private copy installed during the test still count, so every dialog path can run), or use this binary | Unpackaged builds only |
| `DUCKVERT_TEST_LOCK=<file>` | Use this file in place of `engines.lock.json` | Unpackaged builds only |
| `DUCKVERT_TEST_SHELL=1` | Add the right-click entry from an unpackaged build (normally only the installed app does) | Unpackaged builds only |
| `DUCKVERT_TEST_UPDATE_URL=<url>`, `DUCKVERT_TEST_UPDATE_KEY=<base64 SPKI>` | Check this release endpoint (a local test server; `http:` allowed) with this public key, and run the automatic check in an unpackaged build | Unpackaged builds only |

A policy test (P-HOOK-01) asserts that every variable but `DUCKVERT_USER_DATA` is ignored when `app.isPackaged` is true.

## 4. Helpers

All in `tests/helpers/`, written in-house.

| Helper | Does |
|---|---|
| `tempDir()` | Creates a unique folder under the OS temp folder; registers removal with `t.after` |
| `fixture(name)` | Absolute path of a fixture; fails clearly if it is missing |
| `probeImage(file)` | Format, width, height, frame count, has-alpha, metadata keys (via sharp) |
| `probeMedia(file)` | Duration, per-stream codec, size, frame rate, bitrate, channels, sample rate (via ffprobe) |
| `probePdf(file)` | Page count, page sizes, text of a page, embedded image count (via pdfium / pdf-lib) |
| `pixelDiff(a, b)` | Mean absolute difference per channel between two images of equal size |
| `testContext(engines)` | A `RunContext` with no-op callbacks, for tests that call a runner directly; engine paths are given per test |
| `rejectsWith(promise, code)` | Asserts a rejection with a `ConvertError` of that code and returns the error |
| `seeded(seed)` | Small deterministic random generator (integers, strings, picks) |
| `fakeEngine` | A Node script that plays an engine: prints given progress lines, sleeps, exits with a given code, spawns a grandchild, or ignores termination signals. Driven by its arguments |
| `httpFixtureServer()` | Local `node:http` server with switches: honour or ignore `Range`, redirect chain, stall after N bytes, drop the connection, wrong `Content-Length`, HTTP 404/500 |
| `fakeWorker()` | An in-process stand-in for a worker process that speaks the worker protocol, with scripted behaviour (succeed, fail, hang, never reply) |
| `runJob(spec)` | Integration helper: runs one job through the real registry, runner and commit code without Electron, returning the finished `Job` |
| `spec(path, from, to, extra)` | A convert `JobSpec` with default options, writing next to the source; `extra` overrides any field |
| `convert(t, fixture, from, to, options)`, `ok(job)` | Copies a fixture into a fresh folder and runs one job on it with `runJob`; `ok` asserts that a job is `done` and shows its error if not |
| `listAsar(file)`, `readAsarFile(file, path)` | Packaging helper (`tests/helpers/asar.ts`): reads the file list and packed files of `app.asar` without a package |
| `testPrintHost()` | Integration helper (`tests/helpers/print-host.ts`): starts Electron once per test process on `print-host-main.mjs`, which runs the app's real print host and window. `runJob` sends print calls there after the same checks main makes, so markup → PDF integration tests print for real. Requests travel over a local socket (a named pipe on Windows) named in `DUCKVERT_PRINT_SOCKET`, because Electron's main process cannot read stdin on Windows. It needs a display (`xvfb-run` on Linux CI), and on Linux CI the Noto CJK and colour-emoji fonts for I-MRK-09 |
| `listTree(dir)` | Recursive file listing, used to assert "nothing left behind" |
| `processAlive(pid)` | Whether a process still exists, used after cancel |
| `processesFor(dir, match)` | Linux: the processes with `dir` on their command line that pass `match`, used to find engines left running. Always empty elsewhere |
| `killTreeAndWait(child)` | Kills a child and everything it started (`taskkill /T /F` on Windows, the process group on POSIX) and waits for it to exit, so a test's temp folder can be removed |

`tests/helpers/fuses.ts` reads Electron's fuse wire back from a binary (K-05),
and `tests/helpers/ipc-samples.ts` holds one valid request per IPC channel for U-VAL and U-IPC.

## 5. Fixtures

Generated by `scripts/make-fixtures.mjs` into `tests/fixtures/` unless marked committed.
Each under 100 KB, with two generated (never committed) exceptions whose purpose needs the
size: `long.pdf` (300 pages, about 125 KB) and `images.pdf` (four photographic JPEGs, about
210 KB).

| Group | Fixtures |
|---|---|
| Images | 64×48 photo-like gradient in png, jpg, webp, avif, tiff, gif, bmp, ico; png with transparency; 16-bit png; CMYK jpg; jpg with EXIF orientation 6 and GPS tags; jpg with embedded Display P3 profile; animated gif (5 frames); animated webp; multi-page tiff; svg with and without `width`/`height`; heic laid out as phones save it (`phone.heic`, committed: a synthetic gradient in 512 px tiles with a 90° rotation, 7 KB, made on macOS by running `sips -s format heic -s formatOptions 40` on a 1400×1000 JPEG with EXIF orientation 6); 1×1 png; 8000×8000 solid png |
| Video | 2 s 320×240 clips: mp4 (H.264 + AAC), mkv (H.264 + AAC), mkv (VP9 + Opus), webm, mov, avi, flv, wmv, mpeg, 3gp, ts; mp4 with no audio; mp4 with two audio tracks; mkv with a text subtitle track; mkv with chapters and title metadata; 10-bit HEVC clip tagged HDR; variable-frame-rate clip; portrait clip with rotation metadata; odd dimensions (321×241) |
| Audio | 2 s tone in mp3, wav, flac, m4a, aac, ogg, opus, aiff, wma; mp3 with ID3 tags and cover art; mono 8 kHz wav; 24-bit 96 kHz flac; 5.1 flac |
| PDF | 1 page text; 5 pages mixed sizes (A4 and Letter, portrait and landscape); 300 blank numbered pages; image-heavy (4 JPEGs at 300 DPI); scanned (image only, no text); with a CMYK image; with form fields; password-protected; restricted (encrypted with an empty open password); truncated file; PDF 2.0 file |
| Office (committed) | docx, doc, odt, rtf, txt with headings, a table and an image; xlsx, xls, ods with two sheets; pptx, ppt, odp with three slides; docx using a font that is not installed; an empty docx |
| Markup | md with every supported element (headings, table, task list, code block, relative image, raw HTML); html with inline CSS; html with `<script>`, remote image, remote stylesheet, `<iframe>`, `<meta refresh>` and a `file:` link outside its folder |
| Data | csv with quoted fields, embedded commas and quotes; tsv; json array of flat objects; yaml with anchors; xml with attributes, namespaces, CDATA, mixed content; xml with a DOCTYPE entity bomb. Other CSV, JSON, YAML and Latin-1 inputs are written inside the tests |
| XLSX (committed) | Listed in XLSX-LIBRARY.md section 10 |
| Hostile | Zero-byte file; text file named `.png`; png named `.jpg`; jpg truncated at 50%; mp4 with a damaged header; playlist file referencing a URL and `/etc/passwd`; svg with an external entity and a remote `<image>`; zip bomb named `.xlsx`; 50,000×50,000 png header (decompression bomb) |
| Names | The small png copied under: spaces, `quote's "name".png`, `ünïcødé 文件 🦆.png`, `-leading-dash.png`, `trailing.dot..png`, `semi;colon&amp.png`, a 200-character name, `CON.png` (skipped on Windows), a name with a newline (POSIX only) |

## 6. Unit tests

### 6.1 Format catalogue — `src/shared/formats.ts`

| ID | Test |
|---|---|
| U-FMT-01 | Every format has an ID, label, at least one extension, at least one MIME type and a category |
| U-FMT-02 | No extension maps to two formats |
| U-FMT-03 | `formatFromExtension` is case-insensitive and accepts a leading dot |
| U-FMT-04 | Unknown extension returns `undefined` |
| U-FMT-05 | Aliases resolve: `jpeg` → `jpg`, `tif` → `tiff`, `htm` → `html`, `yml` → `yaml`, `m4v` → `mp4` |
| U-FMT-06 | Every format ID used by any descriptor exists in the catalogue |

### 6.2 Options — `src/shared/options.ts`

| ID | Test |
|---|---|
| U-OPT-01 | Missing keys are filled with defaults, for each field kind |
| U-OPT-02 | Unknown keys are rejected with the key named |
| U-OPT-03 | Numbers below `min` and above `max` are clamped; non-multiples of `step` are snapped |
| U-OPT-04 | Wrong types are rejected for each kind (string for number, number for boolean, and so on) |
| U-OPT-05 | `enum` rejects a value not in `choices` |
| U-OPT-06 | `size` accepts `null` and positive integers; rejects 0, negatives, fractions, `NaN`, `Infinity` |
| U-OPT-07 | `text` with `pattern` rejects a non-matching value |
| U-OPT-08 | `color` accepts `#rgb` and `#rrggbb` only |
| U-OPT-09 | A field hidden by `showIf` is ignored if sent and gets its default |
| U-OPT-10 | For every route of every descriptor: `options()` returns unique keys, each default passes its own validation, and each `showIf` refers to an existing key |
| U-OPT-11 | Every lossy route exposes `maxBytes` of kind `size`; no lossless-only route does |
| U-OPT-12 | Input that is not an object (`null`, array, string) is rejected without throwing |

### 6.3 Naming — `src/shared/naming.ts`

| ID | Test |
|---|---|
| U-NAM-01 | `photo.png` → jpg gives `photo.jpg` |
| U-NAM-02 | Only the last extension is replaced: `archive.tar.png` → `archive.tar.jpg` |
| U-NAM-03 | Name taken: ` (1)` is added; with ` (1)` taken, ` (2)`; continues past ` (9)` to ` (10)` |
| U-NAM-04 | Source already ends in ` (1)`: result is `name (1) (1).ext`, not a renumbering |
| U-NAM-05 | Compress adds `-compressed`; merge adds `-merged` to the first input's stem |
| U-NAM-06 | Several outputs: folder `<stem>/`, files `<stem>-001.ext`; padding widens to the count (`-0001` for 1,000 or more) |
| U-NAM-07 | Folder name collision follows the same ` (1)` rule |
| U-NAM-08 | A file with no extension, a dot-file (`.env`), and a name ending in a dot are handled without losing the stem |
| U-NAM-09 | Result never exceeds 255 bytes; a long stem is shortened, keeping the suffix and extension |
| U-NAM-10 | On Windows rules: reserved names (`CON`, `NUL`, `COM1`) get a suffix; trailing dots and spaces are removed; characters `<>:"/\|?*` are replaced |
| U-NAM-11 | Collision check is case-insensitive when told the file system is; `fileSystemRules` gives the rules per platform |
| U-NAM-12 | Unicode names are preserved and compared after normalisation (NFC and NFD forms of the same name collide) |
| U-NAM-13 | Seeded fuzz, 500 cases: output is always a valid single path segment, never equals an existing name under `rename`, and never contains a path separator |

### 6.4 Validation guards — `src/shared/validate.ts`

| ID | Test |
|---|---|
| U-VAL-01 | For every IPC channel: a correct payload passes |
| U-VAL-02 | For every IPC channel: `undefined`, `null`, a number, an array, and an object with a missing, extra or mistyped field are each rejected |
| U-VAL-03 | Path fields reject empty strings, relative paths, strings containing a NUL byte, and strings over 32,767 characters |
| U-VAL-04 | Array fields reject more than the stated maximum (5,000 paths, 5,000 specs) |
| U-VAL-05 | Guards never throw; they return a result |
| U-VAL-06 | A payload with `__proto__` or `constructor` keys does not alter any prototype |
| U-VAL-07 | The `pages` of a merge input holds only numbers, ranges and commas, up to 100,000 characters; the page of a preview is a whole number from 1 |

### 6.5 Settings — `src/shared/settings.ts`, `src/main/settings-store.ts`

| ID | Test |
|---|---|
| U-SET-01 | Missing file → defaults |
| U-SET-02 | Invalid JSON → defaults, and the bad file is kept as `settings.json.bad` |
| U-SET-03 | One invalid field → that field's default, others kept |
| U-SET-04 | Unknown fields are dropped on save |
| U-SET-05 | Save writes a temporary file and renames; a simulated crash between the two leaves the old file intact |
| U-SET-06 | `settings:set` with a partial object merges and returns the full object |
| U-SET-07 | `output.mode = 'folder'` without a folder is rejected |
| U-SET-08 | Concurrency values outside the allowed range are clamped |
| U-SET-09 | `lastOptions` is stored per route key and capped at 200 entries |
| U-SET-10 | Two saves in quick succession end with the second value on disk |
| U-SET-11 | At quit, a settings save that has not reached the disk is written synchronously (no temporary file left); with nothing pending nothing is written |
| U-SET-12 | Every change (`set` and remembered options) is announced once with the new settings, which main sends as `settings:changed`; a refused change is not |

### 6.6 Registry — `src/main/registry.ts`

| ID | Test |
|---|---|
| U-REG-01 | Expanding every route of every descriptor yields no duplicate `(op, from, to)` |
| U-REG-02 | Every descriptor in `descriptors.ts` has a runner with the same ID in `runners.ts`, and the reverse; each entry loads the runner it is named after |
| U-REG-03 | `resolve` returns the right converter for one sample of every row in CONVERSIONS.md |
| U-REG-04 | Unsupported pair → `unsupported-route` |
| U-REG-05 | Arity is enforced: two inputs on a one-to-one route, one input on a merge route with a minimum of two, mixed formats on a route that does not list them |
| U-REG-06 | Compress requires `to` equal to the input's format |
| U-REG-07 | `lane` as a function: markup → docx returns `office`; markup → pdf returns `light` |
| U-REG-08 | `needsEngine` is true exactly for the routes CONVERSIONS.md marks as needing LibreOffice |
| U-REG-09 | A read-only format (heic, svg, wma, flv) never appears as a target |

### 6.7 Format detection — `src/main/inspect.ts`

| ID | Test |
|---|---|
| U-DET-01 | Each fixture with a binary signature is detected from content with its extension removed |
| U-DET-02 | mp4, mov, m4a, heic and avif are told apart by their `ftyp` brand |
| U-DET-03 | mkv and webm are told apart by EBML doctype |
| U-DET-04 | odt, ods, odp are told apart by the `mimetype` entry |
| U-DET-05 | docx, xlsx, pptx fall back to extension; a ZIP with another extension is unsupported |
| U-DET-06 | Text formats are detected by extension |
| U-DET-07 | png named `.jpg` → format `png` with a mismatch note |
| U-DET-08 | Text file named `.png`, zero-byte file, and a file shorter than the longest signature → unsupported, no exception |
| U-DET-09 | Folder input expands recursively, in a stable sorted order, skipping hidden files and `.duckvert-partial-*` folders |
| U-DET-10 | Expansion stops at 5,000 files and reports that it was truncated |
| U-DET-11 | A symlink loop does not hang; a symlink to a file is followed once |
| U-DET-12 | A path that does not exist or cannot be read yields an entry with a reason, not a thrown error |
| U-DET-13 | Only the first 4,100 bytes are read (asserted with a file whose remainder is unreadable) |

### 6.8 Queue — `src/main/queue/queue.ts`

All with `fakeWorker` and mock timers.

| ID | Test |
|---|---|
| U-QUE-01 | Jobs in one lane start in the order they were added |
| U-QUE-02 | Never more than the lane limit run at once; raised to the limit as soon as jobs are waiting |
| U-QUE-03 | Lanes are independent: a full `heavy` lane does not delay `light` jobs |
| U-QUE-04 | Light limit `auto` is `clamp(floor(cores / 2), 1, 4)` for 1, 2, 4, 8 and 64 cores |
| U-QUE-05 | Changing a lane limit in settings takes effect for the next job without disturbing running ones |
| U-QUE-06 | Status moves only along allowed transitions; an illegal transition is refused and logged |
| U-QUE-07 | Every transition emits exactly one `updated` event carrying only changed fields |
| U-QUE-08 | Progress events are limited to 10 per second per job; the final 100% and the terminal status are never dropped |
| U-QUE-09 | Progress never goes backwards and stays within 0–1; out-of-range values from a worker are clamped |
| U-QUE-10 | Cancel a queued job: becomes `cancelled`, never starts |
| U-QUE-11 | Cancel a running job: `cancel` is sent; on reply the job is `cancelled` and its staging folder is removed |
| U-QUE-12 | Cancel when the worker does not reply: after 2 s the worker is killed and reported PIDs are tree-killed |
| U-QUE-13 | Cancel `'all'` cancels queued, waiting and running jobs and leaves finished ones |
| U-QUE-14 | Cancelling a finished job does nothing |
| U-QUE-15 | Retry creates a new job with a new ID and the same spec; the old one is unchanged |
| U-QUE-16 | Worker exits without a result → job `failed` with `internal` and the exit code in the log; the lane continues |
| U-QUE-17 | A result for an unknown or already finished job ID is ignored |
| U-QUE-18 | `enqueue` with a mix of valid and invalid specs queues the valid ones and returns the rest in `rejected` with their index |
| U-QUE-19 | A job needing LibreOffice when it is absent becomes `waiting-engine` and one `needed` event is sent, however many jobs wait |
| U-QUE-20 | Install succeeds → waiting jobs become `queued` in their original order |
| U-QUE-21 | Decline → waiting jobs fail with `engine-missing`; jobs in other lanes are untouched |
| U-QUE-22 | `clearFinished('all')` removes done, failed and cancelled jobs and emits `removed` for each |
| U-QUE-23 | `jobs:list` returns the same state the events would have built |
| U-QUE-24 | Log lines per job are capped at 200, keeping the most recent |
| U-QUE-25 | Queue drained with the window unfocused and the setting on → one notification; not when focused; not when off; not when everything was cancelled |
| U-QUE-26 | Taskbar progress is the mean of running jobs' progress and is cleared when the queue is empty |
| U-QUE-27 | 10,000 jobs queued and cancelled leaves no retained job objects after `clearFinished` |
| U-QUE-28 | Quitting the app with running jobs cancels them and removes their staging folders before exit |
| U-QUE-29 | After an install, jobs that waited start before jobs queued later, and jobs cancelled while queued never start |
| U-QUE-30 | A job cancelled during set-up ends `cancelled`, without an error, even when the set-up then fails |
| U-QUE-31 | `clearFinished` with IDs forgets only the finished jobs among them |

### 6.9 Worker pool and protocol — `worker-pool.ts`, `src/worker/index.ts`

| ID | Test |
|---|---|
| U-WRK-01 | A worker is started on demand and receives `run` only after it sends `ready` |
| U-WRK-02 | An idle worker is reused for the next job in the lane |
| U-WRK-03 | An idle worker exits after 60 s; a job arriving at 59 s keeps it |
| U-WRK-04 | A worker that never sends `ready` within 10 s is killed and the job fails with `internal` |
| U-WRK-05 | Malformed messages from a worker are ignored and logged, and do not crash main |
| U-WRK-06 | `host-call` `printToPdf` is forwarded and its result returned with the same `callId`; an unknown method returns an error |
| U-WRK-07 | The worker loop: a runner that throws `ConvertError` produces a result with that code; any other throw produces `internal` with the message |
| U-WRK-08 | The worker refuses a second `run` while one is active |
| U-WRK-09 | On `cancel` the worker aborts the signal, kills children and replies `cancelled` |
| U-WRK-10 | A runner returning an output outside its staging folder, a missing file, or an empty file is turned into `internal` |
| U-WRK-11 | Unknown `converterId` → `unsupported-route` |
| U-WRK-12 | A missing input fails with `input-unreadable` and an empty one with `input-corrupt`, before the runner starts |
| U-WRK-13 | When main is gone (checked every 2 s by PID) the worker aborts its job, which kills its engine trees, posts nothing and exits |
| U-WRK-14 | A cancel that arrives while a runner's module is loading ends the job as `cancelled` and the runner never starts |
| U-WRK-15 | Importing `runners.ts` does not load sharp; loading the image runner does |
| U-WRK-16 | `ENOSPC` or `EDQUOT` thrown by a runner's own write gives `disk-full` |
| U-WRK-17 | The worker answers a `preview` request with the same `id`; a missing file or any other failure gives `ok: false` |

### 6.10 Staging and commit — `staging.ts`, `commit.ts`

Run against real temp folders.

| ID | Test |
|---|---|
| U-STG-01 | Staging folder is created inside the destination as `.duckvert-partial-<jobId>` and recorded in the journal |
| U-STG-02 | Destination not writable → `permission-denied` before any work starts |
| U-STG-03 | Single output is moved to its final name; the staging folder and journal entry are gone |
| U-STG-04 | The final file is never visible in a partial state (the move is a rename; asserted by watching the folder) |
| U-STG-05 | `rename` policy picks a free name; two jobs committing the same name at once get different names (run 50 pairs) |
| U-STG-06 | `overwrite` replaces the existing file; `skip` leaves it and adds `skipped-existing` |
| U-STG-07 | `overwrite` never replaces a source file of the same job; it falls back to `rename` |
| U-STG-08 | Several outputs go into `<stem>/` in order with zero-padded names; a stem too long for the number is shortened, and kept names that become equal are numbered, so no output replaces another |
| U-STG-10 | Failure and cancel remove staging and leave the destination as it was (`listTree` before equals after) |
| U-STG-11 | Start-up cleanup removes every folder in the journal and tolerates folders that are already gone or on an unmounted drive |
| U-STG-12 | A corrupt journal file is replaced with an empty one without failing start-up |
| U-STG-13 | Cleanup never removes a folder that is not named `.duckvert-partial-*`, even if the journal lists it |
| U-STG-15 | `outputDir: null` with inputs from different folders uses the first input's folder |
| U-STG-16 | Disk-full during the move (simulated `ENOSPC`) fails the job with `disk-full` and removes staging |

### 6.11 Intake — `src/main/intake.ts`

| ID | Test |
|---|---|
| U-INT-01 | Arguments: the executable, the app path and anything starting with `--` are dropped; the rest are treated as paths |
| U-INT-02 | Relative paths resolve against the second instance's working folder |
| U-INT-03 | A file literally named `--help.png`, passed as an absolute path, is accepted |
| U-INT-04 | Twenty second-instance events within 300 ms produce one `intake:files` batch with twenty files, in arrival order, without duplicates |
| U-INT-05 | Events 400 ms apart produce two batches |
| U-INT-06 | Files arriving before the renderer is ready are held and delivered once it signals |
| U-INT-08 | Paths that do not exist are reported as unsupported entries, not dropped silently |
| U-INT-09 | Failing to get the single-instance lock quits without creating a window |

### 6.12 ffmpeg helpers — `src/converters/lib/ffmpeg*.ts`

| ID | Test |
|---|---|
| U-FFM-01 | Every argument list begins with `-hide_banner -nostdin -y -protocol_whitelist file,pipe -progress pipe:1 -nostats` |
| U-FFM-02 | Input and output paths are absolute and each is a single array element, for every name in the "Names" fixtures |
| U-FFM-03 | Snapshot of the full argument list for each container default (mp4, mkv, webm, mov, avi) |
| U-FFM-04 | CRF matches the table in CONVERSIONS.md for each codec and quality preset |
| U-FFM-05 | Resolution option: `scale=-2:<h>` is added only when the source is taller; never upscales |
| U-FFM-06 | Frame-rate option adds `-r`; "Keep" adds nothing |
| U-FFM-07 | mp4 and mov get `+faststart`; H.264 gets `yuv420p` |
| U-FFM-08 | "Remove audio" adds `-an` and no audio codec arguments |
| U-FFM-09 | Stream-copy decision for each row of the container table; video and audio are decided independently |
| U-FFM-10 | Any of resolution, frame rate, custom quality, or `maxBytes` disables video copy |
| U-FFM-11 | Subtitles: text track → `mov_text` for mp4/mov, copy for mkv (`mov_text` → SRT), WebVTT for webm; bitmap track → dropped with a warning (kept in mkv) |
| U-FFM-12 | Stream mapping: first video; all audio for mkv, first audio otherwise |
| U-FFM-13 | Metadata and chapter mapping arguments are present |
| U-FFM-14 | Two-pass lists: pass 1 writes to the null device for the platform and uses a pass-log file inside staging |
| U-FFM-15 | Progress parser: `out_time_us` lines map to fractions; `N/A`, missing duration, zero duration and values past the end are handled (indeterminate or clamped) |
| U-FFM-16 | Progress parser handles a chunk split in the middle of a line |
| U-FFM-17 | Two-pass progress: pass 1 covers 0–0.5, pass 2 covers 0.5–1, with notes |
| U-FFM-18 | Probe parser: duration, codecs, dimensions, rotation, frame rate from fractions (`30000/1001`), missing fields, audio-only and video-only files |
| U-FFM-20 | GIF: palette generation and use arguments; frame rate, width and loop options |
| U-FFM-21 | Audio targets: encoder and default bitrate per the table; sample rate, channels and bit depth options |

### 6.13 Process handling — `src/converters/lib/spawn.ts`

With `fakeEngine`.

| ID | Test |
|---|---|
| U-SPN-01 | Arguments containing spaces, quotes, `$`, backticks, `;`, `&`, `%VAR%` and newlines arrive unchanged in the child |
| U-SPN-02 | `shell` is never enabled (asserted on the options passed to `child_process.spawn`) |
| U-SPN-03 | Non-zero exit → `engine-failed` with the last stderr lines |
| U-SPN-04 | Executable missing → `engine-missing`, not an unhandled error |
| U-SPN-05 | Abort kills the child and its grandchild; both are gone within 2 s |
| U-SPN-06 | A child that ignores polite termination is force-killed |
| U-SPN-07 | Time limit expiry kills the tree and gives `timeout` |
| U-SPN-08 | Large output (50 MB on stderr) does not block the child or grow memory without bound |
| U-SPN-09 | The child's PID is reported before any output is read |
| U-SPN-10 | The environment passed to the child does not include Electron variables that change engine behaviour (`ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`) |
| U-SPN-11 | stdin is closed, so an engine that prompts cannot hang |
| U-SPN-12 | `mapEngineError` maps each documented stderr pattern to its code |
| U-SPN-13 | An already-aborted signal never starts the process; aborting after completion changes nothing |
| U-SPN-14 | The stdout capture limit is enforced and reported as truncated |
| U-SPN-15 | `allowExitCodes` accepts the listed non-zero codes |
| U-SPN-16 | stderr lines split on a lone `\r` (ffmpeg's status redraws) |
| U-SPN-17 | A callback that throws kills the child and rejects |

### 6.14 LibreOffice manager — `src/main/engines/libreoffice/`

| ID | Test |
|---|---|
| U-LO-01 | Locate order: custom path, then private copy, then system; the first that answers wins |
| U-LO-02 | A candidate that exists but fails `--version`, or takes longer than 5 s, is skipped |
| U-LO-03 | Candidate lists for Linux, Windows and macOS, given a fake file system |
| U-LO-04 | Flatpak and Snap paths are never returned |
| U-LO-05 | The result is cached; `setPath` and install clear the cache |
| U-LO-06 | Lock file parsing: missing platform, malformed hash, non-HTTPS URL and host outside the allow-list are rejected |
| U-LO-07 | Download writes to `.part`, reports monotonic progress, and renames on completion |
| U-LO-08 | Resume: after a dropped connection the next attempt sends `Range` and the final hash matches |
| U-LO-09 | Server ignores `Range` → download restarts from zero and still succeeds |
| U-LO-10 | Redirects are followed up to 5; a loop fails cleanly |
| U-LO-11 | Hash mismatch → file deleted, `install-failed` event, nothing installed |
| U-LO-12 | Size different from the lock file → rejected before hashing completes |
| U-LO-13 | HTTP 404, 500, stall for 30 s and connection refused each fail with a distinct, user-readable reason |
| U-LO-14 | Cancel during download, during verify and during extract leaves no `.part`, no `.tmp` folder, and no private copy |
| U-LO-15 | Disk full during download or extract → `disk-full`, everything removed |
| U-LO-16 | Extraction command lists for Windows (`msiexec /a`), macOS (`hdiutil`, `ditto`, detach always runs, even on failure) and Linux |
| U-LO-17 | Self-test failure removes the unpacked folder and reports the distribution-package hint on Linux |
| U-LO-18 | Install is atomic: the versioned folder appears only after the self-test passes |
| U-LO-19 | Two install requests at once run one install |
| U-LO-20 | Remove deletes only the private copy folder and clears the cache; it refuses while an office job is running |
| U-LO-21 | Conversion argument list contains the private profile, `--headless`, the filter, `--outdir` inside staging, and an absolute input |
| U-LO-22 | Filter strings for each target, including PDF/A, page range and image quality options, and the input filters for PDF and PPT |
| U-LO-23 | Exit code 0 with no output file → `engine-failed` |
| U-LO-24 | The profile path is turned into a valid `file://` URL on Windows (drive letter, backslashes) and with spaces and non-ASCII characters |
| U-LO-25 | The profile's internet settings point at a closed loopback port (manual proxy for HTTP, HTTPS and FTP, no exceptions); existing settings are kept, a changed proxy is put back, and re-applying changes nothing |
| U-LO-26 | The newly unpacked copy gets 30 s for its first version check. Cancelling during that check stops it and removes the temporary installation. Normal lookup still allows 5 s. |

### 6.15 `ar` reader, ICO writer, bridges

| ID | Test |
|---|---|
| U-AR-01 | Lists and extracts members of a hand-built archive; handles odd-length members (padding byte) |
| U-AR-02 | Long member names in both GNU and BSD forms |
| U-AR-03 | Bad magic, truncated header and a member size past the end of the file are rejected |
| U-ICO-01 | Output starts with the ICO header; directory entries match the embedded PNGs; a 256-pixel image is recorded as size 0 |
| U-ICO-02 | Written ICO reads back with the requested sizes |
| U-ICO-03 | Requested sizes larger than the source are produced by upscaling only when the option allows; otherwise skipped with a warning |
| U-BRG-01 | The ffmpeg bridge writes its intermediate PNG inside staging and deletes it |

### 6.16 CSV — `src/converters/data/csv.ts`

| ID | Test |
|---|---|
| U-CSV-01 | Plain rows; quoted fields; embedded delimiter, quote (`""`) and newline inside quotes |
| U-CSV-02 | LF, CRLF and lone CR line endings; a final line with and without a newline |
| U-CSV-03 | Byte-order mark is removed from the first header |
| U-CSV-04 | Delimiter detection for `,` `;` tab and `\|`; a single-column file; a delimiter that appears only inside quotes |
| U-CSV-05 | Empty file, header only, blank lines in the middle and at the end |
| U-CSV-06 | Ragged rows: short rows padded with empty values, long rows keep extra cells under generated names, with a warning |
| U-CSV-07 | Duplicate and empty header names become unique (`name_2`, `column_3`) |
| U-CSV-08 | Unterminated quote → `input-corrupt` with the line number |
| U-CSV-09 | Type detection: integers, decimals, negatives, exponents, `true`/`false`; leading zeros, 16+ digit numbers, `+1`, `1,5`, empty strings, `NaN`, `Infinity`, and values with surrounding spaces stay text |
| U-CSV-10 | Writer quotes fields containing the delimiter, a quote, a newline, or leading/trailing spaces, and nothing else |
| U-CSV-11 | Writer options: delimiter and byte-order mark |
| U-CSV-12 | Values that spreadsheet programs treat as formulas (`=`, `+`, `-`, `@` at the start) are written unchanged, and the route documents that no escaping is applied |
| U-CSV-13 | Seeded fuzz, 500 tables with random text including delimiters, quotes and newlines: `parse(write(t))` equals `t` |
| U-CSV-14 | A 50 MB file parses within the memory budget in section 11 |

### 6.17 ZIP and XLSX

Write every test listed in XLSX-LIBRARY.md section 10, with IDs `U-ZIP-01…` and `U-XLS-01…`
assigned in that order, plus:

| ID | Test |
|---|---|
| U-ZIP-20 | An archive whose entry declares 1 KB but inflates to 1 GB is stopped at 1 KB |
| U-ZIP-21 | Overlapping entries and a directory offset pointing inside an entry are rejected |
| U-ZIP-22 | Seeded fuzz, 200 archives: `openZip(writeZip(parts))` returns identical parts |
| U-ZIP-23 | Flipping any single byte in a small archive never throws anything other than `ConvertError` (every position) |
| U-XLS-15 | Sheet selection: first, all, by name, hidden sheets included, chart sheets skipped with a warning |
| U-XLS-16 | A compound-document file (old `.xls` or password-protected) is refused with `input-unreadable` |
| U-XLS-17 | Corrupt input (not a ZIP, missing workbook part) is `input-corrupt` |
| U-XLS-18 | Text over 32,767 characters is cut with `text-truncated`, never splitting a surrogate pair |
| U-XLS-19 | The writer leaves out null, NaN and Infinity and refuses sheets over the row or column limit |
| U-XLS-20 | Writer part order, reproducible output, and an empty sheet list |
| U-XLS-21 | Strict Open XML namespaces read the same as transitional |
| U-XLS-22 | The 1904 date system |
| U-XLS-23 | Parts are found through the relationship files |
| U-XLS-25…29 | One test per fixture in XLSX-LIBRARY.md section 10 |
| U-XLS-30 | A sheet part with a `<!DOCTYPE` is rejected |
| U-XLS-31 | A cell at `XFD1048576` in an otherwise small sheet fails with `too-large` instead of allocating |
| U-XLS-32 | Seeded fuzz, 200 sheets of random strings, numbers, booleans and nulls: `readXlsx(writeXlsx(s))` equals `s` after trimming trailing nulls |
| U-XLS-33 | Strings containing `&`, `<`, `>`, quotes, control characters, emoji and leading/trailing spaces survive a round trip |
| U-XLS-34 | A real workbook saved by Excel for iOS (`tests/fixtures/local/excel-ios.xlsx`, git-ignored because it holds names) reads with no warnings, and every cell equals the value read from its sheet XML by an independent regex parser; merged ranges, hyperlinks, `x14ac` attributes and styled empty cells are present |

### 6.18 Data shapes — `src/converters/data/`

| ID | Test |
|---|---|
| U-DAT-01 | Tabular → tree: array of objects keyed by header; without header, arrays of values |
| U-DAT-02 | Tree → tabular: array of flat objects; column order is first-seen order; missing keys give empty cells |
| U-DAT-03 | Nested objects flatten to `a.b.c`; arrays are written as JSON text; a key that already contains a dot is kept distinct |
| U-DAT-04 | An object with exactly one array-of-objects property uses that array, with a warning |
| U-DAT-05 | A scalar, an array of scalars, an array mixing objects and scalars, and an object with two array properties each fail with `shape-mismatch` and a specific explanation |
| U-DAT-06 | An empty array produces a header-less empty output, not an error |
| U-DAT-07 | JSON: indent option; non-ASCII kept as is; large integers beyond 2^53 are kept as text with a warning; duplicate keys keep the last |
| U-DAT-08 | Invalid JSON → `input-corrupt` with line and column |
| U-DAT-09 | YAML: anchors and aliases resolve; multi-document input becomes an array; `no`, `on`, `yes` stay strings (YAML 1.2 rules); dates stay strings |
| U-DAT-10 | YAML output: strings that look like numbers or booleans are quoted so they round-trip |
| U-DAT-11 | XML → tree: attributes as `@_name`, text as `#text`, repeated elements as arrays, CDATA as text, namespaces kept in names |
| U-DAT-12 | XML → tabular finds the first repeated element; a document without one fails with `shape-mismatch` |
| U-DAT-13 | Tree → XML: root and row names from options; keys that are not valid element names are sanitised with a warning, stay distinct and are the same in every row; letters of every script are valid; text is escaped |
| U-DAT-14 | XML with a DOCTYPE entity bomb is rejected quickly with bounded memory |
| U-DAT-15 | Round trips are lossless for the fixtures: csv→json→csv, json→yaml→json, json→xml→json (for XML-safe data), csv→xlsx→csv |
| U-DAT-16 | Byte-order marks on input for csv, json and xml are accepted; a Latin-1 file produces a warning about encoding rather than silent garbage |
| U-DAT-17 | Files over the size limit fail with `too-large` before being read into memory |
| U-DAT-18 | csv → pdf layout: a small table keeps its size in 10 pt portrait; long text takes the rest of the page; many columns turn the page; more than fit continue on further pages with the first column repeated, every other column exactly once; no page's widths exceed the paper |
| U-DAT-19 | csv → pdf page: markup in a cell is escaped, numbers keep their spelling and align right, the header is a `<thead>`, the policy allows no scripts |
| U-DAT-20 | csv → pdf parts: every row is in exactly one part, parts stay under 20,000 cells, one huge row is a part of its own, a table with no body rows still gives one part |
| U-DAT-21 | csv → pdf layout: a column holds its longest word (a number, `<b>…</b>`, `MMMM`) at the character widths of DejaVu Sans, alone and among other columns |

### 6.19 Size targeting — `src/converters/lib/size-target.ts`

With a fake encoder whose output size is a known function of its settings.

| ID | Test |
|---|---|
| U-SIZ-02 | The search uses at most 8 encodes (one at the top quality, then at most 7 probes) |
| U-SIZ-03 | Target larger than the best-quality result → best quality, one encode |
| U-SIZ-04 | Target below the lowest quality → dimensions are scaled and the search repeats, at most 4 rounds |
| U-SIZ-05 | Unreachable target → smallest result returned with `target-size-missed` and the size reached |
| U-SIZ-06 | An encoder whose size is not monotonic in quality still terminates and never returns a result over target when one under target was seen |
| U-SIZ-07 | PNG ladder is tried in the documented order and stops at the first fit |
| U-SIZ-08 | Video bitrate arithmetic for sample durations and targets matches hand-computed values, including the 3% overhead |
| U-SIZ-09 | Audio share is capped at 20% and snapped down to the ladder |
| U-SIZ-10 | Resolution ladder: height steps down until bits-per-pixel passes the threshold for the codec; never below 240 |
| U-SIZ-11 | One correction pass is made when the first result is over target, with the documented factor; never a third pass |
| U-SIZ-12 | Audio bitrate snaps down to the codec ladder and respects the floors |
| U-SIZ-13 | A percentage target converts to bytes from the input size |
| U-SIZ-14 | Zero or missing duration → the size option is refused with a clear error instead of dividing by zero |
| U-SIZ-15 | A result not smaller than the input in Compress → `already-optimal` |
| U-SIZ-16 | Compress levels map to the settings in CONVERSIONS.md section 4 for every format |
| U-SIZ-17 | The search picks the same quality as trying every one, in at most 5.5 encodes on average for size curves shaped like real encoders' |
| U-SIZ-18 | A limit that even the lowest quality misses is recognised in at most 4 encodes, not 8 |

### 6.20 Print-to-PDF host — `src/main/host/print-to-pdf.ts`

| ID | Test |
|---|---|
| U-PRT-01 | Window options: sandbox on, scripts off, no preload, separate session |
| U-PRT-02 | Request filter: allows `file:` URLs inside the source folder; blocks `http:`, `https:`, `ws:`, `ftp:`, `data:` navigation, and `file:` URLs outside the folder, including `..` and symlink escapes; a name that only starts with two dots is inside |
| U-PRT-03 | Calls are serialised: two requests never load at the same time |
| U-PRT-04 | A page that never finishes loading times out and fails the call |
| U-PRT-05 | Page setup options map to `printToPDF` arguments |
| U-PRT-06 | Main checks each print call against the running job (`src/main/host/print-call.ts`): the page must be the job's input or a file in staging, the PDF must be a `.pdf` in staging, the page setup must be valid; the allowed folders are the page's folder plus, for a staged page, the source's folder. A name that only starts with two dots is inside. Anything else is refused |
| U-PVW-01 | PDF previews (`src/main/host/pdf-preview.ts`): one page at a time, one worker reused and stopped after 60 s idle; the answer is a page count and a `data:image/jpeg` URL |
| U-PVW-02 | A file that hangs for 30 s or crashes the worker gives no preview; the next file gets a new worker |
| U-PVW-03 | A malformed, oversized or mismatched answer gives no preview; shutting down ends the waiting ones and starts nothing new |

### 6.21 Markup rendering — `src/converters/markup/render.ts`

| ID | Test |
|---|---|
| U-MRK-01 | `- [ ]` and `- [x]` list items become disabled checkboxes; `[x]` elsewhere is text; with GitHub extensions off there are no tables, task boxes, strikethrough or bare links |
| U-MRK-02 | Raw HTML in Markdown is escaped (`<script>` shown as text); the page carries a content security policy without scripts; the title is escaped; the stylesheet option adds or removes the `<style>` |
| U-MRK-03 | HTML for LibreOffice: remote URLs in `src`, `srcset`, `<link>`, `<iframe>`, inline styles and `<style>` (`url()`, `@import`), `//host`, `\\server` and `file://server` are replaced, including when written with character references or behind a `>` inside quotes; `<a href>`, text, relative paths and `file:///` stay; old `<base>` tags go and one pointing at the source folder is added |
| U-MRK-04 | Page options (size, margins none/narrow/normal/wide, landscape, backgrounds) map to the print page setup, with defaults for missing or unknown values |

### 6.21 Shell integration — `src/main/shell-integration/`

| ID | Test |
|---|---|
| U-SHL-01 | Windows: the `reg.exe` argument lists for install and uninstall; the command value quotes the executable and `%1` |
| U-SHL-02 | Windows: `AppliesTo` lists every readable extension from the catalogue and nothing else |
| U-SHL-03 | Windows: an executable path with spaces, `&` and non-ASCII characters is written correctly |
| U-SHL-04 | macOS: the generated workflow bundle has the expected files, valid property lists, and the app name escaped |
| U-SHL-05 | Linux: service menu, Nautilus script and Nemo action contents; MIME list from the catalogue; executable bit set where required |
| U-SHL-06 | Linux: each file is written only if that file manager's folder exists |
| U-SHL-07 | Linux AppImage: the executable path comes from `APPIMAGE` |
| U-SHL-08 | Linux: an executable path with spaces is quoted per the desktop-entry rules |
| U-SHL-09 | `uninstall` removes exactly what `install` wrote; running it twice does not fail |
| U-SHL-10 | `status` reports enabled only when every expected artefact exists and points at the current executable |
| U-SHL-11 | A changed executable path triggers re-install on start |
| U-SHL-12 | Failure to write (a file stands where a folder must go, so it fails on every OS and as root) is reported in `detail` and does not crash start-up |

### 6.22 IPC handlers — `src/main/ipc.ts`

| ID | Test |
|---|---|
| U-IPC-01 | Every channel in `IpcInvokeMap` has a handler, and every handler has a channel |
| U-IPC-02 | Every handler rejects an invalid payload without calling its implementation |
| U-IPC-03 | `shell:openPath`, `shell:showInFolder` and `pdf:preview` refuse a path that is not a known input or output |
| U-IPC-04 | `engines:libreoffice:setPath` refuses a path that is not an existing file |
| U-IPC-05 | `settings:set` refuses invalid settings with `invalid-settings` and the reason |
| U-IPC-06 | A handler that throws returns a structured error to the renderer and logs it; main keeps running |
| U-IPC-07 | Requests from a frame other than the app's main frame are refused |
| U-IPC-08 | The preload exposes exactly the functions in the channel map plus `getPathForFile`, and nothing else on `window`. Runs in the end-to-end suite (`tests/e2e/app.spec.ts`), because the preload only exists inside a real renderer |

### 6.23 Logger — `src/main/log.ts`

| ID | Test |
|---|---|
| U-LOG-01 | Lines are appended with timestamp and level |
| U-LOG-02 | At 5 MB the file rotates once; the older rotation is replaced |
| U-LOG-03 | An unwritable log folder does not crash the app |
| U-LOG-04 | File contents are never logged: logging an object with a `Buffer` writes its length only |

### 6.24 Renderer logic — `src/renderer/src/lib`, `stores`

| ID | Test |
|---|---|
| U-RND-01 | Store: subscribe, update, unsubscribe; setting the same value notifies nobody |
| U-RND-02 | Jobs store: applying `added`, `updated`, `removed` in any valid order matches a `jobs:list` snapshot |
| U-RND-03 | Jobs store ignores `updated` for an unknown ID |
| U-RND-04 | Valid targets for one file of each format equal the routes in the descriptors |
| U-RND-05 | "Convert all to" offers only targets valid for every selected file; empty for mixed categories |
| U-RND-06 | Files store: adding the same path twice keeps one row; unsupported files are kept separately with their reason |
| U-RND-07 | Option visibility follows `showIf`; hidden fields are not sent |
| U-RND-08 | Size input: parses `25`, `25 MB`, `1.5GB`, `800kb`, comma decimals; rejects text, zero and negatives; formats bytes back to the same unit |
| U-RND-09 | Formatting helpers: bytes, percentages saved (never negative, never over 100) |
| U-RND-10 | Every `ErrorCode` and every warning code has a message; no message contains a raw code or a stack trace |
| U-RND-11 | Page-range text: `1-3, 7, 10-` parses; `0`, `5-2`, `a-b`, and pages past the end are rejected with a reason |
| U-RND-12 | Split modes produce the expected page groups for a 10-page document |
| U-RND-13 | Reorder helper: move up, down or to an index; indices out of range are ignored |
| U-RND-14 | Virtual list: visible range for scroll positions at the top, middle and end; for an empty list; for a list shorter than the viewport |
| U-RND-15 | Last-used options are applied to a new row for the same route and not for another route |
| U-RND-16 | Jobs store applies a burst of `jobs:event`s as one batch, 100 ms later: one copy of the map and one notification for 2,000 events; a batch that changes nothing keeps the same state |
| U-RND-17 | A failure's text shows the plain message once; the converter's reason is added only when it differs, and the name of the failed file comes first when it is known |
| U-RND-18 | PDF previews in the renderer: each page is asked for once, a failure is asked for again next time, at most 1,000 are kept |
| U-RND-19 | Merge pages: a file is one entry until its page count is known, then its pages take its place; a late or repeated count changes nothing |
| U-RND-20 | Merge pages: a page moves anywhere, files are listed by their first page, a file moves as a block, a file without pages stays listed last, reset restores every page |
| U-RND-21 | Merge pages become job inputs: one per run of pages (`3,1-2`), no page list for a whole file; `wholeFiles` ignores the arrangement; main's guard accepts them |

### 6.25 Updates — `src/shared/update.ts`, `src/main/update/`

| ID | Test |
|---|---|
| U-UPD-01 | Versions order by semantic versioning: `0.1.0-rc.1 < rc.2 < rc.10 < 0.1.0 < 0.1.1 < 1.0.0`, numeric pre-release parts before text, a `v` prefix ignored; non-versions rejected |
| U-UPD-02 | The release file name for each install kind equals electron-builder's `artifactName` for it; `SHA256SUMS` lines parse (text and `*` binary marker, CRLF), junk lines ignored |
| U-UPD-03 | Only the release key's Ed25519 signature over the exact checksum text verifies: a changed list, another key, a malformed signature or key all fail; the embedded key is a valid Ed25519 key |
| U-UPD-04 | Release JSON: drafts, pre-releases and non-version tags are ignored; assets with a non-HTTPS URL (unless a test allows `http:`) or no size are dropped |
| U-UPD-05 | Install kind: NSIS when the uninstaller sits beside the program; a macOS bundle in a writable folder, not on a disk image or translocated; an AppImage in a writable folder; everything else (package, read-only, development build) has a reason. The AppImage update is saved beside it |
| U-UPD-06 | Applying: NSIS starts the installer detached with `/S --updated --force-run` then quits; macOS copies the bundle out of the dmg beside the running one, renames old out and new in, relaunches and quits; AppImage is made executable, renamed over the old file, started from that path as the app quits; nothing happens when the AppImage path is unknown; when the new macOS bundle cannot be moved into place, the old one is put back and nothing restarts |
| U-UPD-07 | A check reports up to date (same, older or no release), available with or without self-install, or a quiet error when GitHub cannot be reached |
| U-UPD-08 | Install verifies the signed list before any download, downloads with the listed hash and the release size, then applies; a list signed by another key stops before downloading; refused while conversions run (also when one starts during the download: nothing is applied and the update stays on offer with the reason), without an update this copy can install, or before any check |
| U-UPD-09 | Automatic checks start 10 s after start-up and repeat every 6 hours; switching them off cancels the timer and no request is made; overlapping checks share one request |

### 6.26 Policy tests — `tests/policy/`

| ID | Test |
|---|---|
| P-DEP-01 | `dependencies` in `package.json` equals the approved shipped list exactly, and `optionalDependencies` holds only `@img/sharp-wasm32`; `devDependencies` equals the approved tool list exactly. The lists are constants in the test, and changing them requires the user's approval |
| P-DEP-02 | Every dependency version is exact (no `^`, `~`, ranges or tags) |
| P-DEP-03 | No source file imports a package that is not in `dependencies` |
| P-IMP-01 | Import boundaries from IMPLEMENTATION.md section 2 hold for every source file |
| P-IMP-02 | No file under `src/renderer` or `src/shared` imports `node:*` or `electron` |
| P-IMP-03 | `src/main` never imports `runners.ts` or any `run.ts` |
| P-SEC-01 | No occurrence of `shell: true`, `child_process.exec(`, `execSync(`, `eval(`, `new Function(` in `src` |
| P-SEC-02 | `child_process` is imported only by `lib/spawn.ts` and the files listed as exceptions in the test |
| P-SEC-03 | Main window options equal the security checklist values |
| P-SEC-04 | The CSP in `index.html` equals the documented policy |
| P-SEC-05 | `electron-builder.yml` sets every fuse to its documented value |
| P-SEC-06 | No `fetch(`, `http.request`, `https.request` or `net.request`, and no `node:http`/`https`/`net`/`tls` import, outside the downloader (`engines/libreoffice/download.ts`) and the update check (`update/release.ts`) |
| P-SEC-07 | Every URL host in `engines.lock.json` is in the allow-list; every entry has a 64-hex-digit hash and a positive size |
| P-CI-01 | `scripts/ci-scope.mjs`: only a change to prose (`docs/`, Markdown in the root) skips the test matrix; the LibreOffice download runs when its code, the lock file, `package.json`, the workflow or its set-up action changes; an unknown or very long file list runs everything |
| P-CI-02 | In `ci.yml` the test matrix and the LibreOffice download still run when the scope job fails |
| P-CI-03 | `ci` (and `try`, when it installs LibreOffice) sets `DUCKVERT_REQUIRE_LIBREOFFICE`, so a LibreOffice that cannot be found fails the tests |
| P-HOOK-01 | Test-only environment variables are ignored when the app is packaged |
| P-TS-01 | `src/shared` and `src/converters` contain no `enum`, no parameter properties, and only `.ts`-suffixed relative imports |
| P-TRY-01 | The `try` workflow starts only by hand with a read-only token, passes its inputs through the environment, and `scripts/try-tests.mjs` accepts only test files of this repository |
| P-DOC-01 | Every converter ID in the descriptors appears in CONVERSIONS.md and IMPLEMENTATION.md section 6 |
| P-DOC-02 | Every test ID in this file appears in exactly one test name, and every test name with an ID refers to an ID in this file. Reported as a count of missing IDs; from M8 the count must be zero |
| P-WSM-01 | `SHARP_CONVERTERS` lists exactly the converters whose runner loads sharp, and `test:integration:wasm` runs every test file that uses them |
| P-PKG-01 | `fileAssociations` in `electron-builder.yml` (macOS and Linux) list every readable format from the catalogue, each with a MIME type, role Viewer and rank Alternate; Windows has none |
| P-PKG-02 | The NSIS include removes the registry key the right-click entry writes |
| P-PKG-03 | The release workflow builds only a commit that `ci` has passed, runs on `v*` tags with a read-only token except in the publish job, and publishes exactly the file names `artifactName` gives the Windows x64 installer, the Linux x86_64 AppImage and the macOS arm64 dmg; `install-local.mjs` runs the same Windows installer name |
| P-PKG-05 | The publish job signs `SHA256SUMS` with the `UPDATE_SIGNING_KEY` secret through `scripts/sign-checksums.mjs`, which reads the same public key the app embeds and refuses a private key that does not match it |
| P-PKG-04 | `scripts/stage-sharp-wasm.mjs` stages `@img/sharp-wasm32` and its dependencies, without nested `node_modules`, whether npm hoisted `@emnapi/runtime` or nested it under `@img/sharp-wasm32` |

## 7. Integration tests: converters with real engines

All use `runJob`, real fixtures and the probes. LibreOffice tests are skipped when it is
absent, except in CI, where it is installed (section 15).

### 7.1 Route coverage (generated)

I-ALL-01 to -04 are one test per route: one conversion is checked for its format, the untouched
source and a clean destination, and a second one for the ` (1)` suffix. As separate tests they ran
every route's conversion five times instead of twice.

| ID | Test |
|---|---|
| I-ALL-01 | For every `(op, from, to)` expanded from the descriptors: convert the fixture for `from` with default options; the job is `done`; each output is non-empty and its **detected** format is `to`. An image keeps its width and height (not for svg, heic and ico, which have their own tests); video and audio keep the duration within ± 0.2 s and get a default codec from the tables in CONVERSIONS.md. A route with no fixture fails the test |
| I-ALL-02 | For every route: the source file's bytes and modification time are unchanged afterwards |
| I-ALL-03 | For every route: nothing is left in the destination except the outputs |
| I-ALL-04 | For every one-to-one route: running it twice gives two files (` (1)` suffix) |
| I-ALL-05 | For every route from png: each "Names" fixture variant of the input converts successfully |
| I-ALL-06 | For every route: the zero-byte and truncated inputs fail with `input-corrupt` or `input-unreadable` (a truncated data file may also fail with `shape-mismatch`, since half a YAML or JSON file can parse into another shape), within 30 s, leaving nothing behind |

### 7.2 Images

| ID | Test |
|---|---|
| I-IMG-02 | Lossless pairs (png↔tiff, png↔bmp, png→webp lossless) reproduce pixels exactly (`pixelDiff` = 0) |
| I-IMG-03 | Lossy pairs stay close to the source (`pixelDiff` under the stated threshold) |
| I-IMG-04 | Higher quality gives a larger file than lower quality, for jpg, webp, avif |
| I-IMG-05 | EXIF orientation 6 is applied: output dimensions are swapped and the orientation tag is absent or 1 |
| I-IMG-06 | Transparency → jpg uses the background colour option (white by default, another colour when set) |
| I-IMG-07 | Transparency is kept for png, webp, avif, gif, tiff, ico |
| I-IMG-08 | Resize by maximum box keeps aspect ratio and never upscales; resize by percent; odd results are rounded consistently |
| I-IMG-09 | "Remove metadata" removes EXIF, GPS and XMP; without it they are kept for formats that support them |
| I-IMG-10 | A Display P3 source keeps its profile for png, webp, avif and tiff (jpg → jpg is not a route) and becomes visually equivalent sRGB for gif |
| I-IMG-11 | CMYK jpg and 16-bit png convert to 8-bit RGB targets without colour inversion (checked against reference pixels) |
| I-IMG-12 | Animated gif ↔ animated webp keeps frame count and total duration |
| I-IMG-13 | Animated source to a still target takes the first frame and adds a warning |
| I-IMG-14 | Multi-page tiff takes the first page and adds a warning |
| I-IMG-15 | svg rasterises at the DPI option; an svg without dimensions uses its `viewBox` |
| I-IMG-16 | A tiled, rotated heic, as phones save them, decodes whole and upright (`pixelDiff` against the source picture: the 512 px tiles are joined, not just the first one returned) |
| I-IMG-18 | ico output contains the requested sizes; ico input picks the largest image |
| I-IMG-19 | PNG palette option reduces the colour count to ≤ 256 |
| I-IMG-20 | 1×1 image converts in every pair |
| I-IMG-21 | 8000×8000 image converts within the memory budget |
| I-IMG-23 | svg with a remote image renders without fetching it; svg with an external entity fails with `input-corrupt` (librsvg refuses undefined entities); the local server receives no request in either case |

### 7.3 Video

| ID | Test |
|---|---|
| I-VID-02 | mkv (H.264 + AAC) → mp4 with copy on: both streams are copied (codec parameters identical, run time far below a re-encode) |
| I-VID-03 | mkv (VP9 + Opus) → mp4: video is re-encoded (not valid for copy per the table), result plays |
| I-VID-04 | Copy off forces re-encode |
| I-VID-05 | Each alternative codec per container produces that codec |
| I-VID-06 | Quality presets: Small < Balanced < High in file size |
| I-VID-07 | Resolution option yields the requested height with an even width; a source below the target is not upscaled |
| I-VID-08 | Odd source dimensions (321×241) encode without error |
| I-VID-09 | Frame-rate option changes the output rate; "Keep" preserves it, including `30000/1001` |
| I-VID-10 | Variable-frame-rate source keeps audio and video in sync (stream durations within 0.1 s of each other) |
| I-VID-11 | Rotation metadata: output is displayed upright with correct dimensions |
| I-VID-12 | "Remove audio" gives no audio stream; a source without audio converts without error |
| I-VID-13 | Two audio tracks: both kept for mkv, the first for mp4 |
| I-VID-14 | Text subtitles are kept for mp4, mkv, webm; no subtitle stream for avi, with a warning |
| I-VID-15 | Title metadata and chapters survive |
| I-VID-16 | mp4 output has its index at the start (fast start) |
| I-VID-17 | HDR source adds the warning and still produces a playable file |
| I-VID-18 | Video → each audio format: audio-only output with the right codec and duration; copied when the codec already matches |
| I-VID-19 | Video → audio from a file without audio fails with a clear message |
| I-VID-20 | Progress events increase and end at 1 |
| I-VID-21 | Cancel mid-encode: the job is `cancelled` within 2 s, no ffmpeg process remains, no file remains |
| I-VID-23 | A playlist file referencing a URL and a system file does not cause a network request or read the other file |
| I-GIF-01 | Video → gif: frame rate and width options are honoured; loops forever by default |
| I-GIF-02 | Gif → mp4, webm, mov, mkv: duration matches; even dimensions |

### 7.4 Audio

| ID | Test |
|---|---|
| I-AUD-02 | Bitrate option is reflected in the output (within 15%) |
| I-AUD-03 | Sample rate and channel options; mono → stereo and 5.1 → stereo |
| I-AUD-04 | wav ↔ flac ↔ aiff is lossless at equal bit depth (decoded samples identical) |
| I-AUD-05 | Bit depth option for wav, aiff, flac |
| I-AUD-06 | Tags survive between formats that support them; cover art survives mp3 → m4a and mp3 → flac |
| I-AUD-07 | An 8 kHz mono source to opus and mp3 works (resampled where the codec requires) |
| I-AUD-09 | 5.1(side) sound (AC-3 films) → opus and webm keeps six channels |

### 7.5 PDF tools

| ID | Test |
|---|---|
| I-PDF-01 | One image → pdf for each image format: one page; "fit image" page size equals the image; A4 and Letter sizes; margin option |
| I-PDF-02 | Several images → one pdf: page count and order match the input order; mixed formats |
| I-PDF-03 | A jpg is embedded without re-encoding (embedded stream bytes equal the source) |
| I-PDF-04 | Image with transparency → pdf keeps transparency or flattens to white, per the documented rule |
| I-PDF-05 | Merge: page count is the sum; order follows input order; mixed page sizes are kept |
| I-PDF-06 | Merge keeps text selectable (text extraction returns the page text) |
| I-PDF-07 | Split by ranges, every N pages, and one per page: file count, page counts and file names |
| I-PDF-08 | Split with an open-ended range (`10-`) and with overlapping ranges |
| I-PDF-09 | Invalid ranges fail before any output is written |
| I-PDF-10 | pdf → png, jpg, webp: one image per page; dimensions equal page size × DPI / 72 (± 1 px); page-range option |
| I-PDF-11 | Mixed page sizes give per-page image sizes |
| I-PDF-13 | pdf → txt returns the text; the scanned pdf gives an empty file and a warning |
| I-PDF-14 | Password-protected pdf fails with `encrypted-pdf` in every pdf route |
| I-PDF-15 | Truncated pdf fails with `input-corrupt` |
| I-PDF-16 | PDF 2.0 file and a pdf with form fields merge and split without losing pages |
| I-PDF-17 | Compress, each level: output is smaller for the image-heavy fixtures (`images.pdf`, `photo-page.pdf`), page count and text are unchanged, the 1900 px image is capped at the level's DPI × the page's long side (at Light it may instead stay untouched, when the downsampled JPEG would be larger), the Flate image becomes JPEG (the order of the levels is I-CMP-02); the name ends in `-compressed` |
| I-PDF-18 | Compress leaves the CMYK image untouched and still produces a valid file |
| I-PDF-23 | Split: a part holds no page content or form box of another page, although links, `/P` entries and a shared form field lead there; overlapping ranges still get whole pages |
| I-PDF-20 | Every pdf the app writes re-opens in pdfium and, when LibreOffice is present, in LibreOffice |
| I-PDF-21 | A pdf that is encrypted with restrictions only (empty open password) merges, splits, compresses, renders and gives its text; the pdfs written are not encrypted, Compress keeps the title, and it renders the same as the unencrypted original |
| I-PDF-22 | When one of several inputs fails (merge: password-protected or truncated pdf; images to pdf: unreadable image), the job's error carries that input's path |
| I-PDF-24 | A multi-page tiff whose pages differ in size and colour → pdf: one pdf page per tiff page, in order, each with its own size; the same among other images |
| I-PDF-25 | A preview is the page asked for as a 320 px JPEG with the page count, also when pages of several files are asked for at once or the file is replaced in between; a page past the end, a locked or a truncated pdf has none |
| I-PDF-26 | Merge with page lists: pages of several files alternate in any order with their size and text; an image two pages share is stored once although they are apart; `inputBytes` counts a file once |
| I-PDF-27 | Merge with page lists: nothing of a page that was left out is in the result although links and form fields lead there; a page may be used twice; a page past the end fails with `shape-mismatch` and the file's path |

### 7.6 Office (LibreOffice)

| ID | Test |
|---|---|
| I-OFF-01 | Each text, spreadsheet and presentation format → pdf: page count ≥ 1 and the fixture's known text is present |
| I-OFF-02 | Each within-family pair converts and the result re-opens (converted onward to pdf) |
| I-OFF-03 | pptx with three slides → pdf has three pages |
| I-OFF-04 | xls and ods → csv match the expected values |
| I-OFF-05 | pdf → docx produces a docx containing the fixture's text |
| I-OFF-06 | Page-range and PDF/A options are reflected in the output (page count; PDF/A marker in metadata) |
| I-OFF-07 | An empty document converts to a one-page pdf |
| I-OFF-08 | A document with a missing font converts, with layout allowed to differ |
| I-OFF-09 | Conversion succeeds while another LibreOffice instance is running with the user's own profile |
| I-OFF-10 | Two office jobs queued together both succeed, one after the other |
| I-OFF-11 | Time limit: a tiny limit fails with `timeout` and no `soffice` process remains |
| I-OFF-12 | Cancel during conversion leaves no `soffice` process and no output |
| I-OFF-13 | A corrupt docx fails with `engine-failed` or `input-corrupt`, not a hang |
| I-OFF-14 | The user's own LibreOffice profile folder is not modified by a conversion |
| I-OFF-15 | Works with LibreOffice installed in a path containing spaces |

### 7.7 Markup

| ID | Test |
|---|---|
| I-MRK-01 | md → html contains each element from the fixture (heading, table, task list, code block) |
| I-MRK-02 | Raw `<script>` in Markdown is not executed in md → pdf, and is escaped or kept inert in md → html per the documented rule |
| I-MRK-03 | md → pdf: page count ≥ 1, text present, the relative image is embedded |
| I-MRK-04 | html → pdf with the hostile fixture: no request reaches the local server (stylesheet, `@import`, background, meta refresh, image, object, video); the script's marker text is absent; an outside `file:` frame and image are not loaded (checked by rendering: the solid-green outside image's colour is absent) |
| I-MRK-05 | Page size, margin, landscape and background options change the output page geometry |
| I-MRK-06 | md → docx and html → docx contain the text (LibreOffice) |
| I-MRK-10 | md → docx and html → docx hold the pictures from the source's folder; missing ones and ones outside it are left out with a warning, and no link in the document names the folder (LibreOffice) |
| I-MRK-07 | A long document (at least 200 pages) prints within 120 s |
| I-MRK-08 | Two print jobs at once both succeed (serialised in main) |
| I-MRK-09 | Non-ASCII text (Arabic, Chinese, emoji) appears in the pdf text layer |

### 7.8 Data

| ID | Test |
|---|---|
| I-DAT-01 | Every pair among csv, tsv, json, yaml, xml, xlsx converts the standard fixture and the parsed result equals the expected value, numbers as numbers |
| I-DAT-02 | xlsx with two sheets → csv with "all sheets" gives two files named after the sheets, in a folder named after the workbook |
| I-DAT-03 | xlsx with two sheets → json with "all sheets" gives an object keyed by sheet name |
| I-DAT-04 | The xlsx made from csv opens in LibreOffice (when present) with its values |
| I-DAT-05 | A `shape-mismatch` from JSON and one from XML surface as failed jobs with the explanation in the message (U-DAT-05 covers the shapes) |
| I-DAT-06 | The zip-bomb `.xlsx` fails fast with `too-large` |
| I-DAT-07 | csv → pdf with no LibreOffice: every value is in the text layer exactly as written (`007`, `1.50`, Chinese, `<b>`); page size and orientation options |
| I-DAT-08 | A 7,000-row csv → pdf is printed in parts and joined: every row once and in order, the header on every page, nothing left behind |
| I-DAT-09 | csv → pdf: over 500,000 cells fails with `too-large`, a file with only blank lines with `input-corrupt` |

### 7.9 Compress and size targets

| ID | Test |
|---|---|
| I-CMP-01 | Each format and each level: output is smaller than the input, same format, still opens |
| I-CMP-02 | Strong ≤ Balanced ≤ Light in size, for each format |
| I-CMP-03 | Compress strips image metadata by default and applies orientation first |
| I-CMP-04 | Already-small inputs (a JPEG stored at quality 30 at Light, the text-only PDF at every level) report `already-optimal` and write nothing |
| I-CMP-05 | Output name ends in `-compressed` |
| I-CMP-06 | Formats not offered in Compress (wav, aiff, bmp, tiff) are rejected with `unsupported-route` |
| I-CMP-07 | Compressing a 24-bit FLAC keeps every sample |
| I-SIZ-01 | Image, target 50% of original, for jpg, webp, avif, png: `bytes ≤ maxBytes`; for jpg, webp and avif at least 70% of the target is used (PNG has no quality to search: its ladder stops at the first step that fits, which for the fixture is a palette at about 60%) |
| I-SIZ-02 | Image, tiny target forcing a resize: fits, aspect ratio kept |
| I-SIZ-03 | Image, impossible target (100 bytes, JPEG, whose headers alone are larger): `target-size-missed`, output still opens |
| I-SIZ-04 | Video, target 50%: `bytes ≤ maxBytes`, duration unchanged, plays |
| I-SIZ-05 | Video, target forcing a resolution drop (a 640×480 clip made by the test, 60 KB for 2 s): fits, height stepped down |
| I-SIZ-06 | Video, impossible target: warning, playable file |
| I-SIZ-07 | Audio, target 50% for mp3, m4a, ogg, opus: fits, duration unchanged |
| I-SIZ-08 | PDF, target 50% on the image-heavy fixture: fits; on the text-only fixture: warning |
| I-SIZ-09 | A size target combined with a manual quality option: the size target wins, as documented |
| I-SIZ-12 | Two-pass H.265 works in a folder whose name has an apostrophe (and a colon, outside Windows) |
| I-SIZ-10 | Percentage target in Compress behaves like the equivalent byte target |
| I-SIZ-11 | GIF, target 50%: fits and is still animated (with I-SIZ-01, -04, -07 and -08, every Compress fixture type is covered) |

## 8. Integration tests: pipeline

Queue, worker pool, staging and commit together, with real worker processes where the
harness allows and `fakeWorker` otherwise.

| ID | Test |
|---|---|
| I-PIP-01 | 200 mixed jobs (images, audio, data) all finish; every output exists; lane limits were never exceeded |
| I-PIP-02 | A crash inside a runner (forced abort in native code) fails that job only; the next job in the lane runs |
| I-PIP-03 | Cancel all during a mixed batch: everything stops, no engine processes, no staging folders |
| I-PIP-04 | Kill the main process during a batch, start again: staging folders are removed at start-up; no final file is partial |
| I-PIP-05 | Input deleted after queueing but before running: `input-unreadable`, other jobs continue |
| I-PIP-06 | Destination folder deleted while a job runs: the job fails cleanly |
| I-PIP-07 | Destination becomes read-only before commit: `permission-denied`, staging emptied (a folder cannot be removed from a read-only parent; the journal removes it at the next start) |
| I-PIP-08 | Two jobs with the same input and target finish with distinct names |
| I-PIP-09 | Same input queued for five different targets at once: all succeed (input opened read-only, shared) |
| I-PIP-10 | An input that is being written by another process while converting fails or succeeds, never hangs |
| I-PIP-11 | Read-only source folder with a chosen output folder works |
| I-PIP-12 | Source on a different drive or mount than the output works (staging is created on the destination) |
| I-PIP-13 | Output folder path containing spaces, non-ASCII characters and (Windows) over 260 characters |
| I-PIP-14 | LibreOffice missing: office jobs wait, image jobs in the same batch finish; after a (faked) install the office jobs run |

### 8.1 Updates

| ID | Test |
|---|---|
| I-UPD-01 | Against a local release server with a test key: the update is found, the installer downloaded with the real downloader into a folder that does not exist yet, verified against the signed list and handed to the installer step; the API request carries no credentials or cookies |
| I-UPD-02 | An installer whose bytes do not match the signed checksum is never handed to the installer and is not left under its final name |


## 9. End-to-end tests

Playwright launches the built app with `DUCKVERT_USER_DATA` set to a fresh folder and
`XDG_DATA_HOME` inside it, so nothing a test does reaches the real file-manager folders; the
packaged-app tests do the same. Files
enter through launch arguments (the same path the right-click entry uses) or through a
stubbed file dialog. Controls are located by role and accessible name, never by CSS class.

| ID | Test |
|---|---|
| E-APP-01 | The app starts, shows the Convert screen, and has no console errors or failed resource loads |
| E-APP-02 | `window` exposes `api` and no `require`, `process` or `ipcRenderer` |
| E-UPD-01 | With a local release server announcing a newer version, "Check now" shows the update banner (a development build offers the download page and says why); Later hides it; the automatic-check box is on by default |
| E-UPD-02 | With automatic checks switched off, no update request is made past the first check time |
| E-APP-03 | A second launch with a file adds it to the first window and exits; the first window is focused |
| E-APP-04 | Reloading the window during a batch restores the job list and progress |
| E-APP-05 | Closing the window during a batch asks for confirmation; confirming cancels jobs and leaves no staging folder |
| E-APP-06 | Twenty second launches with one file each, started together (what Explorer does for a multi-selection), put all twenty files in the one window |
| E-APP-07 | Starting the app with twenty files on the command line (what the Nautilus script, Dolphin and Nemo do) lists all twenty in Convert |
| E-APP-08 | Launches that arrive while the first process is still starting (a multi-selection in Explorer with Duckvert closed) lose no file |
| E-CNV-01 | Launch with a png: a row shows its name, size and "PNG"; choose JPEG; Start; the row reaches "done"; the file exists |
| E-CNV-02 | The target list for a png contains every image target and PDF, and nothing else |
| E-CNV-03 | An unsupported file appears in the excluded list with a reason and is not part of the batch |
| E-CNV-04 | A png named `.jpg` shows the mismatch note |
| E-CNV-05 | "Convert all to" sets every row; it is hidden for mixed categories |
| E-CNV-06 | The options panel shows the route's fields; changing quality changes the output size; the value is remembered for the next file of the same route |
| E-CNV-07 | Max file size set through the size input yields a file under the limit |
| E-CNV-08 | A failing file shows a plain message, a Details view with log text, and Retry; Retry after fixing the cause succeeds |
| E-CNV-09 | "Show in folder" and "Open" call the shell with the output path (asserted by stubbing the shell module) |
| E-CNV-10 | Cancel on a running video row: the row shows "cancelled" within 2 s; no output file |
| E-CNV-11 | Cancel all stops every row |
| E-CNV-12 | Choosing an output folder sends outputs there; the default writes next to the source |
| E-CNV-13 | Start is disabled with no files, with no target chosen, and while a batch is starting |
| E-CNV-14 | Removing a row before Start excludes it; Clear finished removes done rows only |
| E-CNV-15 | 1,000 files loaded: the list scrolls smoothly (virtualised), Start works, and during the run a sidebar click shows the new screen within 500 ms, timed inside the page (click to the first frame with the new heading); the page must also start handling the test's request within 1 s, so a blocked renderer still fails. Playwright's own click and polling are left out of the 500 ms: on the Linux CI runner they alone took about 250 ms |
| E-CNV-16 | Folder passed as input expands to its files |
| E-CNV-17 | "Cancel all" and "Clear finished" on Convert leave Compress's running and failed jobs alone, and Convert's own failed or cancelled rows keep Retry |
| E-CMP-01 | Compress with each level produces a smaller file and shows the saved percentage |
| E-CMP-02 | Compress with a target size; with a percentage |
| E-CMP-03 | An already-optimised file shows the "already optimised" state and no file is written |
| E-CMP-04 | A format not offered in Compress shows the suggestion to convert instead |
| E-CMP-05 | A number field takes digits one by one; its limits apply when it is left, and an empty field goes back to the last number |
| E-CMP-06 | More than 5,000 files: the screen says that only the first 5,000 were added |
| E-CMP-07 | A finished batch is announced through the live region |
| E-PDF-01 | Merge three pdfs after reordering by keyboard: page order follows the list |
| E-PDF-02 | Split with ranges; an invalid range shows an inline error and disables Start |
| E-PDF-03 | Images to PDF with reordering and page size |
| E-PDF-04 | PDF to images with DPI and page range; outputs land in a folder named after the source |
| E-PDF-05 | The PDF tools lists and the Compress settings are still there after visiting another screen |
| E-PDF-06 | A merge with a password-protected pdf fails with a message that names that file and appears once |
| E-PDF-07 | With "Show and arrange pages" on, Merge shows a picture of every page of each pdf and the page counts; a locked pdf is one card with "No preview"; a path the user did not add is refused; Split shows none |
| E-PDF-08 | In a window so low that the grid scrolls, pages dragged into any order across files, with a mark where the page will go and without lighting up the drop area; the order survives a visit to another screen and the merged pdf follows it |
| E-PDF-09 | Pages moved and removed by keyboard: the focus stays with the page, the move is announced; the remove button; Reset pages; Start is disabled when only one file has pages left |
| E-PDF-10 | "Show and arrange pages" is off at first: no pages are shown and whole files are merged, also after an arrangement was made; switching it on again brings the arrangement back |
| E-PDF-11 | A page moved by keyboard to the other end of a long grid is scrolled into view |
| E-ENG-01 | With `DUCKVERT_TEST_LO=missing`, starting a docx → pdf shows the dialog with size and source; the row shows "waiting" |
| E-ENG-02 | "Not now" fails the office row with the "LibreOffice is required" message; an image row in the same batch finishes |
| E-ENG-03 | "Choose existing install…" with a valid path runs the job; with an invalid path shows an error and keeps the dialog |
| E-ENG-04 | Download against the local server (all three platforms, fake package): progress is shown, the job runs afterwards, Settings shows it installed |
| E-ENG-05 | Cancel during download returns to the dialog; nothing is installed |
| E-ENG-06 | A wrong hash shows a failure message with a manual-install link |
| E-ENG-07 | Settings → Engines: Remove deletes the private copy; status updates |
| E-SET-01 | Theme switch applies immediately and persists across restart; "System" follows the OS setting |
| E-SET-02 | Conflict rule: rename, overwrite and skip each behave as described when the output exists |
| E-SET-03 | Concurrency setting changes how many light jobs run at once |
| E-SET-04 | Settings persist across restart; a corrupted settings file starts the app with defaults |
| E-SET-05 | Right-click toggle calls install and uninstall and shows the resulting status |
| E-SET-06 | A default output folder set before a restart is shown in Convert and used by Convert, Compress and PDF tools |
| E-A11Y-01 | Every interactive element on each screen is reachable with Tab in a sensible order and has an accessible name |
| E-A11Y-02 | The whole convert flow can be completed with the keyboard only |
| E-A11Y-03 | Dialogs trap focus, close with Escape, and return focus to the control that opened them |
| E-A11Y-04 | Progress and completion are announced through a live region |
| E-A11Y-05 | With reduced motion requested, no animation runs longer than a fade |
| E-A11Y-06 | Text contrast meets 4.5:1 in light and dark themes (computed from the CSS variables) |
| E-A11Y-07 | At 200% zoom and at a 800×600 window nothing is clipped or overlapping |
| E-A11Y-08 | A conversion that finishes before the screen saw it running (all its updates arrive in one batch) is still announced |
| E-UI-01 | Very long file names are truncated with the full name available on hover and to assistive technology |
| E-UI-02 | Compare Convert, Compress and PDF tools in light and dark themes, empty and populated. The populated Merge view shows all six page thumbnails from two PDFs. Record baselines in `tests/e2e/a11y.spec.ts-snapshots/` on the development machine with `--update-snapshots`. Check both themes visually because changes within the pixel tolerance can leave an old baseline in place. CI skips this test because fonts differ. |

## 10. Security tests

In addition to the policy tests (6.25) and those marked in other sections.

| ID | Test |
|---|---|
| S-01 | The renderer cannot navigate: `location.href = 'https://example.com'` and a link click are both blocked |
| S-02 | `window.open` returns nothing and opens no window |
| S-03 | An inline script injected into the page is blocked by the CSP |
| S-04 | A file name containing HTML (`<img src=x onerror=…>.png`) is displayed as text |
| S-05 | Log text and error messages containing HTML are displayed as text |
| S-06 | Dropping an `.html` file adds it as a file to convert; it is never loaded into the window |
| S-07 | The print window cannot reach the app's preload, IPC, session cookies or storage |
| S-08 | With no network at all, a route of every converter still works. Linux: the conversions run inside a new network namespace (`unshare -rn`), which has only loopback, so any attempt to reach the network fails the job. (Planned as a recording proxy over the whole integration suite; the namespace is stricter and needs no proxy. Only Linux runs it.) |
| S-09 | The packaged app refuses `ELECTRON_RUN_AS_NODE=1` and `--inspect` |
| S-10 | A download whose redirect leads to a host outside the allow-list is still accepted only if the hash matches, and no credentials or cookies are sent |
| S-11 | A private LibreOffice copy that has been modified after install is detected by the self-test or the version check failing; the app offers reinstall |
| S-12 | Every hostile fixture in section 5 (plus the zip bomb and the XML entity bomb) gives its one expected result (`too-large` for the decompression bomb, `done` for the png named `.jpg`, `input-corrupt` for the rest) within 60 s, in real worker processes whose peak memory (VmHWM, Linux) stays under 1.5 GB (I-VID-23 checks that a playlist reads nothing else) |
| S-13 | A symlink in the destination named like the staging folder is not followed (staging creation fails safely) |
| S-14 | An output folder that is a symlink to a protected location fails with `permission-denied` rather than writing elsewhere |
| S-15 | Engine binaries are run only from the app's resources folder or the verified LibreOffice location, never from `PATH` for ffmpeg |
| S-16 | LibreOffice makes no network request: an HTML file with a remote stylesheet, image, background and frame, converted to docx with the app's profile, sends nothing to a local server standing in for the remote host (the same file with a fresh profile does, which proves the test can see a request) |

## 11. Performance and robustness tests

Budgets are starting values for CI hardware. Record the measured number in the test output;
change a budget only with a note explaining why.

| ID | Test | Budget |
|---|---|---|
| R-01 | Cold start to interactive window | under 3 s |
| R-02 | 1,000 small png → webp | under 120 s; main-process event-loop delay p95 under 100 ms |
| R-03 | Inspect 5,000 files (the faster of two passes, so a busy shared CI runner does not decide it) | under 5 s |
| R-04 | Main-process memory after 2,000 finished jobs and Clear finished | within 30 MB of the starting value |
| R-05 | Renderer memory with 5,000 rows | under 300 MB |
| R-06 | Worker memory for the 300-page pdf → images | under 1.5 GB |
| R-07 | Worker memory for the 8000×8000 image | under 1.5 GB |
| R-08 | Cancel latency for ffmpeg, LibreOffice and an in-process converter, on every OS; the engine's processes are gone (process-group kill on POSIX, `taskkill` on Windows) | under 2 s each |
| R-09 | Progress event rate with 8 jobs running | at most 10 per second per job |
| R-10 | Soak `[slow]`: 30 minutes of repeated mixed batches with random cancels (seeded), in real worker processes | no leaked processes, staging folders or file handles; the post-collection JavaScript heap of the main side grows by less than 50 MB (lowest value in the last third against the first third). RSS is reported but not judged: glibc keeps and returns memory in steps of tens of MB (161 → 269 → 161 MB in one run) |
| R-11 | Stream copy of a 1 GB mkv → mp4 `[slow]` | under 60 s; destination free space needed ≈ output size only |
| R-12 | 2 GB video encode `[slow]` completes with correct duration | — |
| R-13 | Disk nearly full: a job that cannot fit fails with `disk-full` and frees what it wrote, both when ffmpeg writes the file (BMP) and when Node does (TIFF) (Linux: a 3 MB tmpfs mounted in a user namespace) | — |
| R-14 | 100 workers started and stopped in sequence all exit and are reaped | — |
| R-15 | Main-process CPU for the bookkeeping of a 10,000-job batch (conversions that finish at once, then Clear finished) | under 3 s (it was 6 s when every finished job walked the whole list, and is about 0.3 s now) |

## 12. Platform-specific tests

Run only on the named OS in the CI matrix.

| ID | OS | Test |
|---|---|---|
| X-WIN-01 | Windows | Paths with drive letters, backslashes, UNC shares (`\\server\share`) and over 260 characters convert |
| X-WIN-03 | Windows | The staging folder has the hidden attribute |
| X-WIN-04 | Windows | Registry install writes the keys under `HKCU`; uninstall removes them (run against the real registry in CI) |
| X-WIN-05 | Windows | `soffice.com` is used; its exit code is read correctly |
| X-WIN-06 | Windows | A file open in another program (locked) fails with `input-unreadable` |
| X-WIN-07 | Windows | Case-insensitive name collision is detected |
| X-MAC-01 | macOS | `open-file` delivers files while running (the event is emitted in the running app); at launch from Finder is a manual check |
| X-MAC-02 | macOS | Bundled ffmpeg and ffprobe are signed (ad hoc) and built for arm64 (X-ALL-02 runs them) |
| X-MAC-03 | macOS | Names in NFD form (as the file system returns them) match NFC names from the UI |
| X-MAC-04 | macOS | The workflow bundle is written to `~/Library/Services` and removed |
| X-MAC-05 | macOS | Closing the last window keeps or quits the app per the documented choice, and jobs are handled accordingly |
| X-LNX-02 | Linux | Output is not staged in `/tmp` (asserted by converting with a read-only tmpfs mounted over `/tmp` in a user namespace) |
| X-LNX-03 | Linux | Service menu, Nautilus script and Nemo action are written under a temporary `XDG_DATA_HOME` and removed; the Nautilus script, run with a stand-in executable, passes paths with spaces, `*` and `$` through unchanged |
| X-LNX-04 | Linux | Runs under both X11 and Wayland sessions (launch test under each in CI) |
| X-LNX-05 | Linux | Names that are not valid UTF-8 are listed with a reason, never crash |
| X-ALL-02 | each | `ffmpeg -encoders` on the bundled binary lists every required encoder |

## 13. Packaged-app tests

Run after `npm run dist` or `electron-builder --dir`, against the unpacked build and, where CI
allows, the installed one (`npm run test:packaged`; each test skips with a reason when no
packaged app exists). Playwright cannot drive the packaged app, because its
`EnableNodeCliInspectArguments` fuse is off; K-01 therefore reads the start-up line from the
app's log instead.

| ID | Test |
|---|---|
| K-01 | The packaged app starts and reports its version |
| K-02 | One conversion of each engine family works in the packaged app: image (sharp), video (ffmpeg), pdf → image (pdfium), md → pdf (print), csv → xlsx (in-house) |
| K-03 | The app archive contains no test files, fixtures, source maps, or `engines.lock.json` entries for other platforms' binaries |
| K-04 | Only the current platform's ffmpeg binaries are bundled, and they are executable |
| K-05 | Fuses have the documented values (read back from the binary) |
| K-06 | File associations are present in the package metadata for every readable extension, as an alternate handler (Linux `.desktop` MIME types and macOS `Info.plist` `CFBundleDocumentTypes`) |
| K-07 | Installer size is under 200 MB (the rpm and deb are built, and so checked, only by the `release` workflow and a local `npm run dist`) |
| K-08 | Linux: the rpm (Fedora) and deb (Debian) install and uninstall cleanly in a container, leaving no `/opt/Duckvert` and no desktop file. Downloads images and dependencies, so it runs only with `DUCKVERT_TEST_CONTAINERS=1` and podman or docker |
| K-09 | Windows: silent install and uninstall as a normal user; the context-menu key is gone after uninstall |
| K-10 | The licences file lists every shipped package and engine (sharp's WebAssembly build and its dependencies count as shipped only on Linux) |
| K-11 | `scripts/install-local.mjs --no-package` (what `npm run app:install` runs after packaging) into a throw-away home: on Linux, the app lands in `~/.local/opt/duckvert`, the desktop entry passes `desktop-file-validate` with `Exec="…" %F`, `Icon=duckvert` and every readable MIME type, the icons and `~/.local/bin` link exist; on macOS, `Duckvert.app` lands in `~/Applications`; on both, a second install replaces the copy cleanly and `--uninstall` removes it plus any right-click entry pointing at this copy while leaving other files and another copy's right-click entry alone; on Windows (in CI or with `DUCKVERT_TEST_WIN_INSTALL=1`), installs silently via NSIS, verifies the first-start right-click key and removes both on `--uninstall` |
| K-12 | In-app update replaces a real running packaged copy and relaunches cleanly on each OS: macOS bundle swap from `.dmg` (`codesign --verify` passes and `.duckvert-update-*` is cleaned on restart), Linux AppImage started without FUSE through extract-and-run and swapped in place, Windows NSIS `/S --updated --force-run` |
| K-13 | A released copy finds the newest release on GitHub, installs it from the banner's button, quits, and the new version opens its window by itself; on Linux the AppImage is then the published file. Needs the network and 400 MB of downloads, so it runs only with `DUCKVERT_TEST_UPDATE_FROM=<version, or path of an installer>`. `K-12` calls the install step itself, so it cannot see whether the app restarts |

## 14. Manual checks

What automation cannot judge. Run on each OS before a release; record the result and date in the release notes.

- [ ] Install on a clean machine (no Node, no LibreOffice, no ffmpeg) and convert one file per category
- [ ] First-launch warnings (SmartScreen, Gatekeeper) match the README instructions
- [ ] Real LibreOffice download and install from the dialog, on a normal home connection; again on a throttled one; again with the connection cut mid-way and resumed
- [ ] Right-click entry appears for supported files only, with the app closed and open, for 1, 20 and 100 selected files
- [ ] Drag and drop of files, a folder, and a mixed selection from the file manager
- [ ] Output of each category opened in the usual program: Photos/Preview, a browser, VLC, Excel, Word, Acrobat
- [ ] A written XLSX opens in Excel without a repair prompt
- [ ] A docx with a complex layout converted to pdf looks right next to the original
- [ ] Video played start to end with sound in sync after conversion and after a size-targeted compress
- [ ] Quality judgement: Light, Balanced and Strong look as their names suggest for a photo, a screenshot and a video
- [ ] Dark and light themes look correct; system theme change is followed live
- [ ] Screen reader (NVDA, VoiceOver, Orca) can complete a conversion
- [ ] Laptop sleep and wake during a long encode: the job continues or fails cleanly
- [ ] External drive removed during a conversion: clear failure, app stays usable
- [ ] Network share as source and as destination
- [ ] Two monitors with different scaling: the window is sharp on both
- [ ] Uninstall removes the app and the right-click entry; user data handling matches the documented behaviour

## 15. CI and flaky tests

**Matrix.** The workflow runs on Linux, Windows and macOS (arm64): policy → unit →
integration → build → end-to-end → packaged-app tests. It runs on pushes to `main`, on pull
requests and by hand (`workflow_dispatch`). Tests that need `tests/fixtures/local/` skip in
CI, because those files are never committed.

**What runs for a change.** The `scope` job (`scripts/ci-scope.mjs`) lists the changed files: for
a pull request against its base, for a push against the last commit on `main` whose `ci` run
passed. A change to prose only runs lint and the unit and policy tests on Linux (some of them read
the docs) instead of the three-OS matrix. The real LibreOffice download runs only when something
it depends on changed; that includes `package.json`, so it runs before every release. A run
started by hand, and any doubt about the file list, runs everything.

**Local fixtures.** `tests/fixtures/local/` (git-ignored) holds real files that carry personal
data and so are never committed: `excel-ios.xlsx` (a workbook saved by Excel for iOS; it has
names). `fixture()` looks there after the committed and generated folders, and the tests that
need them skip with a reason when they are absent.

**Electron on Ubuntu CI.** Ubuntu 24.04 blocks unprivileged user namespaces, so Electron cannot
start its sandbox from `node_modules` and the Markdown/HTML → PDF tests fail with "The SUID
sandbox helper binary was found, but is not configured correctly". The Linux jobs lift that
block with `sysctl` first. Tests never pass `--no-sandbox`.

**LibreOffice in CI.** Installed from the runner's package manager before integration
tests. `DUCKVERT_REQUIRE_LIBREOFFICE=1` makes `testSoffice()` throw when it finds no LibreOffice
that converts a file, so every test that needs it (`I-OFF`, `I-MRK`, `I-PDF-20`, `I-DAT-04`, the
Office routes) fails instead of being skipped.

**One OS, a few files.** The `try` workflow (`.github/workflows/try.yml`, by hand) runs named test
files on one OS, optionally by name pattern, repeated, and with LibreOffice. Use it to reproduce
and fix a failure that appears on only one OS, then let `ci` confirm the result.

After a release, use it to have the previous public version update itself from GitHub on each OS
(`K-13`): `gh workflow run try.yml -f os=ubuntu-latest -f files=tests/packaged/real-update.test.ts
-f update_from=0.1.5`.

**Time limits.** Every `ci` step that has hung a runner, or could, has its own `timeout-minutes`:
the LibreOffice installs, integration, end-to-end and packaged-app tests.

**Slow suite.** `[slow]` tests and the real-download test run nightly and before a release,
not on every push. They live in `tests/slow/*.test.ts` (R-11, R-12 in `media.slow.test.ts`)
and skip with a reason when the temp folder lacks the free space they need.

**LibreOffice in tests.** `tests/helpers/libreoffice.ts` picks `DUCKVERT_TEST_SOFFICE`, then
a private copy in `.cache/lo` (made by running the real-download slow test with
`DUCKVERT_LO_CACHE=.cache/lo`), then a system install — and only one that can really convert a
file. The office fixtures are committed under `tests/fixtures/office/` and were made by
`scripts/make-office-fixtures.mjs` from hand-written flat ODF files; the legacy `.ppt` is over
400 KB however small, so `npm run fixtures` makes it from `slides.odp` when LibreOffice is
available. The engine-dialog tests (E-ENG) serve a fake package (`tests/helpers/fake-libreoffice.ts`: `.tar.gz` on Linux, `.dmg` on macOS) from the local server and skip on Windows.

**Options.** A converter's integration tests use every one of its options at least once.

**Flaky tests.** A test that fails without a code change is a bug. It may be marked with a
skip and an issue reference for a short time; it is never retried automatically,
and never deleted to make CI green.

**Reporting.** A test run reports counts of passed, failed and skipped. An agent reporting
results states all three and lists every skipped test with its reason.
