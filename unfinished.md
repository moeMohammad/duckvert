# Unfinished

What could not be done or verified, and why. Each entry says what is missing and what is
needed to finish it. Remove an entry when it is resolved.

## Needs a push (CI on Windows and macOS)

The user has not yet allowed pushing to GitHub, so the CI workflow (`.github/workflows/ci.yml`)
has never run. Everything below was verified on Fedora Linux x64 only.

- **M0 "done when": CI passes lint, typecheck, one unit test and one e2e launch test on all
  three OSes; `ffmpeg -version` runs from the fetched binary in CI.** Not run. On Linux all of
  these pass locally (`npm run lint`, `typecheck`, `test`, `test:e2e`, `test:integration`
  X-ALL-02, `test:packaged` K-01 and K-05).
- **darwin-arm64 ffmpeg** (Martin Riedl 9.1 build) is pinned by hash, and its published codec
  list contains every required encoder, but it has never been executed. X-ALL-02 and
  X-MAC-02 will check it in CI.
- **win32-x64 ffmpeg** (BtbN shared build) is pinned by hash but has never been executed.
- TESTING.md section 16 asks for every milestone's tests to pass "on all three OSes". Every
  test run so far ran on Linux only. Platform-specific code that has never run: `taskkill`
  tree-kill, `attrib +h` on staging folders (X-WIN-03), Windows path rules in commit, native
  sharp in the worker on Windows and macOS.
- M1 tests that need Windows or macOS and were not run: X-WIN-01, X-WIN-03, X-WIN-07, X-MAC-03.
- M2 tests that need Windows or macOS and were not run: X-WIN-02 (taskkill), X-MAC-02 (the
  macOS ffmpeg build is signed and runs on arm64).
- M3 on Windows and macOS: the LibreOffice download, `msiexec /a` and `hdiutil`/`ditto`
  installs, `soffice.com` (X-WIN-05) and the engine dialog end to end (E-ENG uses a fake Linux
  package) have never run. ROADMAP M3 asks for "a clean VM of each OS"; only Fedora 45 was
  used, with the real 26.8.3.1 download (53 s, then a real conversion). Ubuntu is unverified.
- M4–M8 tests written for Windows and macOS and never run: X-WIN-06 (locked file), X-MAC-05
  (closing the window), K-09 (NSIS silent install and uninstall; the `installer.nsh` macro is
  untested), and the macOS and Windows sides of K-02, K-04, K-07 and E-UI-02.
- **Installers for Windows and macOS have never been built.** `npm run dist` was run on Linux
  only (AppImage 167 MB, deb 169 MB, rpm 144 MB after `compression: maximum`). The NSIS and dmg
  sizes against the 200 MB budget (K-07) are unknown.
- **E-UI-02 screenshots** were recorded on this machine (Fedora, KDE fonts). The test is
  skipped in CI because other machines render text differently; re-record with
  `npx playwright test tests/e2e/a11y.spec.ts -g E-UI-02 --update-snapshots` after UI changes.

## M8: manual test pass (needs a person on each OS)

ROADMAP M8 lists checks that need hands on a real machine. None were done; on Linux most of
them have automated stand-ins, named after each item.

- Install on a clean machine, launch, convert one file of each category. (Linux: K-08 installs
  the rpm and deb in clean containers; K-02 converts one file per engine in the packaged app.)
- LibreOffice download flow from a machine without it. (Linux: the real download ran once at
  M3 in the slow suite; E-ENG-* use a fake package.)
- Right-click entry with the app closed and with it open. (See "M7: right-click entry".)
- Cancel a video conversion; check no process and no partial file remain. (I-PIP and R-08
  check this automatically on Linux.)
- Fill the disk during a conversion; the job fails with a clear message. (R-13 on a 3 MB tmpfs.)
- Convert from a read-only folder to a chosen output folder. (I-PIP covers it on Linux.)
- File names with spaces, quotes, non-Latin characters, and a leading dash. (I-ALL-05.)
- Uninstall removes the app and the right-click entry. (K-08 for the packages; Windows K-09
  not run; Linux leaves the per-user entry, see above.)
- SPEC section 14 items 1, 2, 3 and 5 are "on all three platforms" or "on a clean machine";
  they are verified on Linux only.

## M7: right-click entry

- **Not tried in a real file manager.** On Linux the generated files were checked by content,
  the Nautilus script was run with 20 paths (X-LNX-03), and E-APP-06/07 check that 20 files
  from one start or 20 separate starts land in one window. Nobody clicked "Convert with
  Duckvert" in Nautilus, Dolphin or Nemo, because that needs a desktop session driven by hand.
  Manual check: install the AppImage or .deb, select 20 files in your file manager, choose
  the entry, once with Duckvert closed and once with it open.
- **Windows and macOS not run** (X-WIN-04, X-MAC-01, X-MAC-04). The registry commands and the
  Quick Action bundle are unit-tested for their content only. The `document.wflow` format was
  written from knowledge of Automator files, not copied from one Automator saved; it may need
  adjusting on a Mac.
- **Older Dolphin.** KDE Frameworks 5 reads service menus from
  `~/.local/share/kservices5/ServiceMenus/`; only the KF6 folder (`kio/servicemenus`) is written.
- **Removing the app on Linux** (deb, rpm, AppImage) cannot delete files in the user's home, so
  the entry stays until it is turned off in Settings first. Windows' uninstaller removes it.
- **"Open With" on Windows** is not offered (see IMPLEMENTATION.md section 16); the right-click
  entry is.

## Known limits

- **LibreOffice and network paths on Windows.** The app's LibreOffice profile blocks HTTP,
  HTTPS and FTP fetches (S-16 checks it on Linux). A document that links an image by a
  Windows network path (`\\server\share\a.png`) could still make LibreOffice open that
  path over SMB; the proxy settings do not cover it and no LibreOffice setting was found that
  does. Not tested on Windows.

## Machine note

- This machine's system LibreOffice is only `libreoffice-core` (no Writer, Calc or Impress),
  so it answers `--version` but cannot open documents. The app would pick it up and office
  jobs would fail with "LibreOffice could not open this document". The tests use a private
  copy in `.cache/lo` instead. Installing `libreoffice-writer`, `-calc` and `-impress` fixes
  the system copy.

## Needs files from Excel and Google Sheets

- **XLSX workbooks saved by Excel and Google Sheets** (`tests/fixtures/xlsx/excel-basic.xlsx`,
  `excel-1904.xlsx`, `excel-strict.xlsx`, `gsheets-basic.xlsx`; how to make each is in
  `tests/fixtures/xlsx/README.md`). Neither program runs here. U-XLS-26…29 are skipped with
  that reason, and the M5 "done when" item "XLSX fixtures saved by Excel, LibreOffice and
  Google Sheets all read correctly" is verified for LibreOffice only.
- **An XLSX the app writes opens in Excel** (M5, "checked by hand"). Checked in LibreOffice
  only (I-DAT-04). To check: convert `people.csv` to xlsx and open the result in Excel.

## Needs your review

- **Licence before sharing installers.** SPEC section 13 leaves the app's licence open. The
  installers bundle a GPL ffmpeg build; `out/licenses.txt` (Settings → About) carries ffmpeg's
  GPL text and points to its source, but sharing the installers publicly still needs your
  decision on the app's licence and on how you offer the ffmpeg source.
- **The app icon** (`resources/build/icon.svg`) is a first version drawn for this project;
  replace it if you have a design.

- **sharp runs as WebAssembly on Linux.** Native sharp crashes inside Electron on Linux
  (electron/electron#46323, unfixed). The worker therefore makes sharp fall back to its
  WebAssembly build, `@img/sharp-wasm32`. That package was already installed as part of
  sharp's own dependency tree (it is in `package-lock.json`); nothing was added to
  `package.json` and P-DEP-01 is unchanged. You asked to approve dependency changes, so please
  confirm this is acceptable. The alternatives are a patched sharp build such as
  `@janhapke/sharp-electron`, which is a new package, or doing the image work in ffmpeg, which
  would lose quality search, metadata and colour handling. Details are in IMPLEMENTATION.md
  section 22.

## Needs a file from the user

- **HEIC photo from a phone** (`tests/fixtures/phone.heic`, committed). Nothing on this
  machine can write HEIC: the bundled ffmpeg has no HEIF muxer, ImageMagick has no HEIC
  delegate, and sharp's prebuilt libvips reads AVIF only. Until it exists, the 8 HEIC route
  tests (I-ALL-01…04, 06 for heic → each target, 40 test cases) and I-IMG-16 are skipped with
  that reason, and the IMPLEMENTATION.md section 22 point "the bundled ffmpeg decodes HEIC,
  including tiled images from phones" is **unverified**. If ffmpeg turns out not to compose
  tiled HEIC images, the fallback in section 22 (a decoder package) needs the user's approval.
