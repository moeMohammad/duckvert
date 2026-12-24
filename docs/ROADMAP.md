# Roadmap

Milestones in build order. Each ends in something that runs and is tested. Do not start a
milestone before the previous one meets its "done when" list.

Current milestone: **M8**. M0–M7 are done. Every automated suite passes in CI on Linux, Windows
and macOS (arm64) (2026-12-24), including installers, in-app updates (`K-12`), Windows
`E-ENG-01..07`, clean-runner LibreOffice downloads on Ubuntu and Windows, and real Excel /
Google Sheets XLSX fixtures (`U-XLS-26..29`); `v0.1.0` was the first release on GitHub, with
in-app updates; `v0.1.1` follows with PDF fixes.
M8's "done when" (SPEC.md section 14) still needs the manual pass on each OS. The
HEIC routes pass with a real phone photo on Linux.

Every milestone also requires the tests listed for it in [TESTING.md](TESTING.md) section 16
to exist and pass on all three platforms.

## M0 — Scaffold

- electron-vite project with main, preload, renderer and worker entries; TypeScript strict; Biome;
  only the packages listed in IMPLEMENTATION.md section 1
- Window with the security settings from IMPLEMENTATION.md section 19; fuses through `electronFuses`
- Typed IPC skeleton (`shared/ipc.ts`, preload `window.api`, one working round trip)
- `engines.lock.json`, `scripts/fetch-engines.mjs`, ffmpeg and ffprobe for all three platforms pinned
- `node:test` and Playwright wired; CI workflow green on the three-OS matrix
- `.gitignore` (`node_modules`, `out`, `dist`, `resources/bin`); the repository and its GitHub remote already exist

Done when: `npm run dev` opens the window on Linux; CI passes lint, typecheck, one unit
test and one e2e launch test on all three OSes; `ffmpeg -version` runs from the fetched binary in CI.

## M1 — Core pipeline with images

- Format catalogue, detection, `files:inspect`
- Converter contract, registry, option validation
- Queue with lanes, worker pool, worker protocol, cancel sequence
- Staging, commit, naming, collision rules, start-up cleanup
- Converter `image` (sharp routes; HEIC, BMP and ICO bridges)
- Convert screen: drop zone, file rows, target select, generated option form, job rows

Done when: every image route in CONVERSIONS.md section 2 has a passing integration test;
1,000 small PNGs convert to WebP with the UI responsive; cancelling removes the staging
folder; killing the app mid-batch leaves no staging folders after the next start.

## M2 — Video, audio, GIF

- ffmpeg argument builders, probe, progress parser
- Converters `video`, `audio`, `gif`; stream-copy path
- Taskbar progress, finish notification

Done when: every route in sections 3 and 5 passes; MKV (H.264/AAC) → MP4 uses stream copy;
progress moves smoothly; cancelling a running encode leaves no ffmpeg process within 2 seconds.

## M3 — LibreOffice

- Locate, run with private profile, time limit
- Converter `office`
- `waiting-engine` state, engine dialog, download with resume, verify, per-platform extract, self-test
- Settings → Engines page

Done when: every route in section 7 passes where LibreOffice is installed; on a clean VM
of each OS, DOCX → PDF goes through the dialog, downloads, installs and converts; a
corrupted download is rejected; cancel during download leaves nothing behind; conversion
works while the user's own LibreOffice is open.

## M4 — PDF tools

- Converters `pdf-from-images`, `pdf-merge`, `pdf-split`, `pdf-to-images`, `pdf-to-text`; PDF → DOCX route in `office`
- PDF tools screen with reorderable lists and page-range input

Done when: every route in section 6 passes; a 300-page PDF renders to images without
exhausting memory (pages are processed one at a time); a PDF that needs a password fails with `encrypted-pdf`.

## M5 — Markup and data

- Print-to-PDF host service and locked-down window
- Converter `markup`; converter `data` with the shape rules, own CSV parser, own ZIP and XLSX library (build from XLSX-LIBRARY.md)

Done when: every route in sections 8 and 9 passes; an HTML file with a `<script>` and a
remote image produces a PDF with neither executed nor fetched (asserted in a test);
round trips CSV → JSON → CSV and JSON → YAML → JSON are lossless for the fixtures; XLSX
fixtures saved by Excel, LibreOffice and Google Sheets all read correctly; an XLSX the app
writes opens in LibreOffice (and in Excel, checked by hand).

## M6 — Compress and max file size

- `size-target` library; `maxBytes` option on all lossy routes
- Compress routes on `image`, `video`, `audio`, `gif`; converter `pdf-compress`
- Compress screen; "already optimised" handling

Done when: for each fixture type, a target of 50% of the original yields a file at or
under the target; an impossible target yields the `target-size-missed` warning and a
playable/openable file; compressing an already-compressed file writes nothing.

## M7 — Right-click integration

- Intake from arguments, second instance and `open-file`, with batching
- Shell integration for Windows, macOS, Linux; Settings toggle
- `fileAssociations` for "Open With"

Done when: on each OS, selecting 20 files and choosing "Convert with Duckvert" adds all
20 to one window, whether or not the app was running; turning the setting off removes the entry.

## M8 — Polish and release

- Settings screen complete; themes; last-used options
- Keyboard and screen-reader pass; reduced motion
- Error messages reviewed for every `ErrorCode`
- Installers for the three platforms; release workflow (a `v*` tag publishes a GitHub Release with the Windows x64 `.exe`, Linux AppImage, macOS arm64 `.dmg` and `SHA256SUMS`); About screen with third-party licences
- README install notes for the unsigned Windows and macOS builds
- In-app updates: alert for a new release; download, verify (signed checksums) and install it, then restart (IMPLEMENTATION.md section 23)

Manual test pass on each OS:

- [ ] Install on a clean machine, launch, convert one file of each category
- [ ] LibreOffice download flow from a machine without it
- [ ] Right-click entry with the app closed and with it open
- [ ] Cancel a video conversion; check no process and no partial file remain
- [ ] Fill the disk during a conversion; the job fails with a clear message
- [ ] Convert from a read-only folder to a chosen output folder
- [ ] File names with spaces, quotes, non-Latin characters, and a leading dash
- [ ] Uninstall removes the app and the right-click entry

Done when: the list in SPEC.md section 14 is fully checked.

## After v1

Not planned in detail. Candidates, roughly by value: saved presets, target format directly
in the right-click menu, hardware-accelerated encoding, multi-step routes
(PPTX → images), trim and crop, ebooks, archives, a command-line interface, signing and notarization.
