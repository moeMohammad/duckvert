# Duckvert — Product Spec

Related documents:

- [docs/CONVERSIONS.md](docs/CONVERSIONS.md) — every supported format pair, engine and option
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — process model, data flow, security
- [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) — contracts, layout, algorithms, packaging
- [docs/XLSX-LIBRARY.md](docs/XLSX-LIBRARY.md) — the in-house ZIP and XLSX library
- [docs/TESTING.md](docs/TESTING.md) — every required test, by ID
- [docs/ROADMAP.md](docs/ROADMAP.md) — milestones in build order

## 1. Summary

A desktop app that converts and compresses files locally: images, video, audio, Office
documents, PDFs, and text/data files. The user drops files in, picks a target format, and
gets the results next to the originals. Everything runs on the user's machine.

## 2. Agreed decisions

| Topic | Decision |
|---|---|
| Name | Duckvert; app ID `app.duckvert.desktop`; npm package name `duckvert` |
| Shell | Electron, one codebase for all platforms |
| Platforms | Linux x64, Windows x64, macOS Apple Silicon |
| Core scope | Images, video, audio, GIF, Office → PDF, images → PDF |
| Extra scope | PDF tools (merge, split, compress, PDF → images, PDF → Word), text and data (Markdown, HTML, CSV, TSV, JSON, YAML, XML, XLSX) |
| Bundled engines | ffmpeg and ffprobe, sharp (libvips), pdfium, pdf-lib |
| XLSX | Read and written by Duckvert's own ZIP and XLSX library, not a third-party package and not LibreOffice (docs/XLSX-LIBRARY.md) |
| Dependencies | Third-party packages only where truly needed; everything else is written in-house (list in IMPLEMENTATION.md section 1) |
| LibreOffice | Not bundled. Detected on the machine when a job needs it. If missing, the app asks, and on confirmation downloads and installs a private copy |
| Extras | Right-click integration in the file manager; "max file size" option; a Compress mode |
| Not in v1 | Ebooks, archives, saved presets, editing tools (trim, crop) |
| Privacy | No telemetry, no uploads. Network use: the LibreOffice download the user confirms, and a check for new Duckvert versions (can be turned off) |
| Updates | Tells the user when a new version is out; one click downloads, verifies and installs it, then restarts (section 10) |

## 3. Platforms

| Platform | Package | Notes |
|---|---|---|
| Linux x64 | AppImage, rpm, deb | Primary development machine is Fedora |
| Windows 10/11 x64 | NSIS installer, per-user (no admin) | Unsigned: SmartScreen shows a warning on first run |
| macOS 13+ arm64 | dmg | Not notarized: first launch needs System Settings → Privacy & Security → Open Anyway |

Builds are produced natively on each OS in CI, because the app ships native binaries
(sharp, ffmpeg) that differ per platform.

## 4. Modes

The app has four screens, selected from a sidebar.

### 4.1 Convert

1. The user adds files by drag and drop, a file picker, or the file manager's right-click entry.
   Dropping a folder adds its files recursively.
2. Each file appears as a row showing name, size and detected format. Detection reads the
   file's content, not only its extension.
3. Each row has a target format dropdown listing only valid targets. When all rows are of
   the same category, a "Convert all to" control sets them together.
4. A gear on each row opens that conversion's options (quality, resolution, bitrate, max
   file size, and so on). Options default to the last values used for that format pair.
5. Start runs the batch. Rows show progress, and can be cancelled individually or all at once.
6. A finished row shows the output size and offers "Show in folder" and "Open". A failed row
   shows a plain reason, a "Details" view with the engine log, and "Retry".

Unsupported files are listed with the reason and excluded from the batch.

### 4.2 Compress

Same file list, but the output keeps the input's format and gets smaller. The user chooses either:

- a level: Light, Balanced, Strong; or
- a target: a maximum size (for example 25 MB) or a percentage of the original.

Supported for JPEG, PNG, WebP, AVIF, GIF, video, lossy audio and PDF. If the result would
not be smaller than the original, no file is written and the row says the file is already
optimised.

### 4.3 PDF tools

| Tool | Input → output | Controls |
|---|---|---|
| Merge | Several PDFs → one PDF | Drag files to reorder them; each shows its page count. "Show and arrange pages" (off at first) shows a picture of every page of every file: pages can be dragged into any order, across files, or left out |
| Split | One PDF → several PDFs | Page ranges, every N pages, or one file per page |
| Images to PDF | Several images → one PDF | Drag to reorder, page size (fit image, A4, Letter), margin |
| PDF to images | One PDF → one image per page | Format, DPI, page range |

Compressing a PDF lives in Compress. PDF → Word and PDF → text live in Convert.

### 4.4 Settings

- General: theme (system, light, dark), default output location (for Convert, Compress and PDF tools; Convert can change it for a batch), name-conflict rule, notify when a batch finishes
- Performance: how many light jobs and heavy jobs run at once
- Engines: ffmpeg version; LibreOffice status, path, install, remove, choose an existing install
- Integration: turn the right-click entry on or off
- About: version and third-party licences

## 5. Supported conversions

Summary only. [docs/CONVERSIONS.md](docs/CONVERSIONS.md) is authoritative.

| Category | Reads | Writes |
|---|---|---|
| Images | PNG, JPEG, WebP, AVIF, GIF, TIFF, BMP, HEIC/HEIF, SVG, ICO | PNG, JPEG, WebP, AVIF, GIF, TIFF, BMP, ICO, PDF |
| Video | MP4, MKV, WebM, MOV, AVI, M4V, FLV, WMV, MPEG, 3GP, TS | MP4, MKV, WebM, MOV, AVI, GIF, and any audio format |
| Audio | MP3, WAV, FLAC, AAC, M4A, OGG, Opus, WMA, AIFF | MP3, WAV, FLAC, M4A, AAC, OGG, Opus, AIFF |
| Office | DOC, DOCX, ODT, RTF, TXT, XLS, XLSX, ODS, PPT, PPTX, ODP | PDF, and other formats in the same family |
| PDF | PDF | PNG, JPEG, WebP, DOCX, TXT, PDF (merge, split, compress) |
| Markup | Markdown, HTML | HTML, PDF, DOCX |
| Data | CSV, TSV, JSON, YAML, XML, XLSX | CSV, TSV, JSON, YAML, XML, XLSX, and PDF from CSV |

## 6. Max file size

Any conversion or compression whose output is lossy can take a "Max file size" option.
The app then picks quality, bitrate and, if needed, resolution to land under the limit.

- Images: search for the highest quality that fits; reduce dimensions only if the lowest
  acceptable quality still does not fit.
- Video: compute the bitrate from the duration and encode in two passes; step the
  resolution down when the bitrate is too low for the frame size.
- Audio: compute the bitrate from the duration.
- PDF: recompress embedded images at progressively lower settings.

If the limit cannot be met, the smallest result is kept and the row shows a warning with the
size actually reached. The app never produces an unusable file to hit a number.

## 7. LibreOffice on demand

LibreOffice is needed for Office documents, PDF → Word, and Markdown/HTML → DOCX.

1. When the user starts such a job, the app looks for LibreOffice: a path set in Settings,
   then the app's own private copy, then the usual install locations.
2. If found, the job runs. Nothing is shown.
3. If not found, the affected jobs wait and a dialog explains what is needed, shows the
   download size and the source (The Document Foundation), and offers:
   **Download**, **Choose existing install…**, **Not now**.
4. Download shows progress and can be cancelled. The file is verified against a checksum
   shipped with the app, installed into the app's data folder without admin rights, and
   tested. The first startup check allows up to 30 seconds and can be cancelled. The
   waiting jobs then run.
5. "Not now" fails the waiting jobs with "LibreOffice is required". Other jobs are unaffected.

The private copy does not touch any system-wide LibreOffice and can be removed from Settings.

## 8. Right-click integration

Selecting files in the file manager and choosing "Convert with Duckvert" opens the app
with those files loaded in Convert. If the app is already running, the files are added to
the existing window.

| OS | Mechanism |
|---|---|
| Windows | Per-user context-menu entry for supported file types. On Windows 11 it appears under "Show more options" |
| macOS | Finder Quick Action, plus "Open With" |
| Linux | "Open With" everywhere; a direct entry in Nautilus (GNOME), Dolphin (KDE) and Nemo (Cinnamon) |

The entry is on by default, can be turned off in Settings, and is removed on uninstall.
Choosing a target format directly from the right-click menu is not in v1.

## 9. Output rules

- Source files are never modified, moved or deleted.
- Default location is next to the source. Settings can set a fixed folder instead.
- Output name is the source name with the new extension. Compress adds `-compressed`.
- If the name is taken, the default is to add ` (1)`, ` (2)`, … Settings can change this to
  overwrite or skip.
- A job with several outputs (split, PDF → images) writes them into a new folder named after
  the source.
- A file appears under its final name only when complete. Cancelled or failed jobs leave nothing behind.

## 10. Privacy, network and updates

- Files are processed locally. Nothing is uploaded.
- No telemetry, analytics or crash reporting.
- The app makes two kinds of network request: the LibreOffice download, after the user
  confirms; and the update check, which asks GitHub's public release API for the latest
  Duckvert release at start-up (after 10 seconds) and every 6 hours. Settings → Updates turns
  the automatic check off; "Check now" still works. Nothing about the user or their files is sent.
- HTML and Markdown are rendered with scripts disabled and remote content blocked.

Updates:

- When a newer stable release is published (pre-releases are never offered), a banner says
  "Duckvert X is available" with **Update and restart**, **What's new** (the release page) and
  **Later** (hides it until the next start). Settings → Updates shows the same state.
- **Update and restart** downloads the installer for this system from the release, checks it
  against the release's signed checksum list, installs it and starts the new version. It works
  for the Windows installer, a macOS app in a folder the user may write to (such as
  Applications), and the Linux AppImage. Other copies (rpm, deb, built from source, a
  read-only folder, a macOS app still on the disk image) get a button to the download page
  and a sentence saying why.
- It is refused while conversions run. A failed download or a bad signature leaves the
  installed copy untouched and offers to try again.

## 11. Quality requirements

- The window stays responsive during any conversion. All conversion work runs outside the UI process.
- Cancelling stops the engine within 2 seconds and removes partial output.
- A crash in one conversion fails that job only.
- A batch of 1,000 small images runs without the UI stalling.
- Every control is reachable by keyboard and has an accessible name. Reduced-motion is respected.
- Failures show a reason a non-technical user can act on, with the raw log one click away.

## 12. Out of scope for v1

Ebooks, archives, saved presets, trim/crop/rotate editing, OCR, PDFs that need a
password to open, DRM-protected media, hardware-accelerated encoding, HDR tone mapping, camera RAW, HEIC
output, raster → SVG tracing, a command-line interface, translations, code signing and
notarization, macOS Intel, Linux ARM, native Windows ARM.

## 13. Open items

None at the moment.

Decided: releases are published on GitHub Releases. Pushing a `v<version>` tag builds and
publishes one installer per platform (Windows x64 NSIS `.exe`, Linux x64 AppImage, macOS arm64
`.dmg`) with a `SHA256SUMS` file. The rpm and deb are built and tested but not published.

Decided: Duckvert is licensed under the GNU General Public License, version 3 or later
(`LICENSE`), the same licence as the bundled ffmpeg build.

## 14. Version 1 is done when

1. Installers for the three platforms install and launch on a clean machine.
2. Every pair in [docs/CONVERSIONS.md](docs/CONVERSIONS.md) has a passing integration test on all three platforms.
3. On a machine without LibreOffice, converting a DOCX to PDF goes through the download dialog and succeeds.
4. Max file size lands within the limit for the test image, video, audio and PDF fixtures.
5. The right-click entry adds files to a running instance on all three platforms.
6. Cancelling a running video conversion leaves no partial file and no stray process.
7. The quality requirements in section 11 are checked off in the manual test pass.
