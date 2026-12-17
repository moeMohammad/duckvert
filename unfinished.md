# Unfinished

What could not be done or verified, and why. Each entry says what is missing and what is
needed to finish it. Remove an entry when it is resolved.

## Windows (CI has started running)

CI first ran on 2026-12-17 (`ci` on `main`, `release` on tags `v0.1.0-rc.1` to `rc.6`).
`v0.1.0-rc.6` built, tested and published on all three OSes. Fixed since, each verified on CI
runners with a targeted workflow before the full runs:

- **Windows, truncated `.ppt` (I-ALL-06):** LibreOffice guessed "Writer" for the damaged file and
  soffice.bin aborted; `.ppt` now opens with the PowerPoint 97 filter (three passes on
  windows-latest, every `.ppt` route in about 0.5 s, no crash events).
- **macOS, first markup → PDF prints timing out (I-MRK-02/03):** the hidden print window's
  renderer was deprioritised and starved on a busy CPU; reproduced with the CPUs kept busy and no
  LibreOffice, and fixed with `--disable-renderer-backgrounding` (two passes under the same load,
  4–6 s instead of a 120 s timeout).

Still open:

- **After a hard kill of only Duckvert's main process on Windows, a new start can close at once.**
  On windows-latest the killed app's GPU and network processes lived on for over 15 s (and
  survived Stop-Process), and while they did, a new start handed over to them and exited
  (2026-12-17). A user whose Duckvert crashed may need to wait, or end those processes, before
  it opens again. I-PIP-04 therefore kills the whole tree on Windows. Not investigated further.


- **The full `ci` and `release` runs with these fixes** had not finished when this was written.
- **In-app updates have not replaced a real installed copy yet.** The pieces are tested (U-UPD,
  I-UPD with a local server and the real downloader, E-UPD in the app), and the real signing key
  signs and verifies, but an actual update can first happen from `v0.1.0` to a later release.
  Then check on each OS: the NSIS installer with `/S --updated --force-run` closes and restarts
  Duckvert; the macOS bundle swap and relaunch work from `~/Applications` and `/Applications`
  (and macOS does not block the replaced unsigned bundle); the AppImage swap and relaunch work.

- **M0 "done when": CI passes lint, typecheck, one unit test and one e2e launch test on all
  three OSes; `ffmpeg -version` runs from the fetched binary in CI.** Not run on Windows. On
  Linux and macOS arm64 all of these pass locally (`npm run lint`, `typecheck`, `test`,
  `test:e2e`, `test:integration` X-ALL-02 / X-MAC-02, `test:packaged` K-01 and K-05).
- **win32-x64 ffmpeg** (BtbN shared build) is pinned by hash but has never been executed.
- **The publish job's re-run path (`gh release upload --clobber`) has not run.** Publishing
  itself works: `v0.1.0-rc.6` came out with the three installers under their expected names,
  `SHA256SUMS`, and the generated notes after the unsigned-build note. Signing (`SHA256SUMS.sig`)
  was added after rc.6.
- TESTING.md section 16 asks for every milestone's tests to pass "on all three OSes". All
  automated suites now pass on Linux and macOS arm64; Windows has not been run. Platform-specific
  code that has never run: `taskkill` tree-kill, `attrib +h` on staging folders (X-WIN-03),
  Windows path rules in commit, native sharp in the worker on Windows.
- `npm test` passes on Windows 11 (2026-12-17) and on the Windows CI runner; `test:integration`
  passes there apart from the LibreOffice items above. `test:e2e` has not finished on Windows.
- M1 tests that need Windows and were not run: X-WIN-01, X-WIN-03, X-WIN-07. (On macOS, X-MAC-03
  and native sharp in the worker pass.)
- M2 tests that need Windows and were not run: X-WIN-02 (taskkill). (On macOS, X-MAC-02 passes.)
- M3 on Windows: the LibreOffice download, `msiexec /a` install, `soffice.com` (X-WIN-05) and the
  engine dialog end to end (E-ENG uses fake Linux `.tar.gz` and macOS `.dmg` packages) have never
  run. ROADMAP M3 asks for "a clean VM of each OS"; Fedora 45 (53 s) and macOS arm64 (real
  26.8.3.1 DMG download, `hdiutil`/`ditto` extract, self-test and conversion) are verified.
  Ubuntu is unverified.
- **Ubuntu 24.04 and later may not start the AppImage.** These releases block unprivileged user
  namespaces (AppArmor), and Chromium then needs its setuid `chrome-sandbox` helper, which an
  AppImage cannot provide. The first CI run on `ubuntu-latest` (2026-12-17) showed this for the
  print helper started from `node_modules` (fixed in CI with `sysctl`, see TESTING.md section 15).
  The `.deb` makes the helper setuid when installed, so it should be fine; the AppImage and
  `app:install` on Ubuntu have not been tried. A fix might be an AppArmor profile, as other
  Electron apps ship, but `--no-sandbox` is not an option (IMPLEMENTATION.md section 19).
- M4–M8 tests written for Windows and never run: X-WIN-06 (locked file), K-09 (NSIS silent install
  and uninstall; the `installer.nsh` macro is untested), and the Windows side of K-02, K-04, K-07
  and E-UI-02. (On macOS arm64, X-MAC-01..05, E-ENG-01..07, E-SET-05, E-UI-02, K-01..07, K-10,
  K-11, S-09, S-16 and X-ALL-01 all pass.)
- **`npm run app:install` on Windows: install verified, uninstall and K-09/K-11 not run.** First
  run on Windows 11 x64 (2026-12-17): it built `dist/Duckvert Setup 0.1.0.exe`, ran it with `/S`,
  and Duckvert landed in `%LOCALAPPDATA%\Programs\duckvert` with a Start menu shortcut and an
  entry in Settings → Apps. Not yet checked: `npm run app:uninstall` (uninstaller with `/S`),
  the right-click entry the first start adds, and the K-09 and K-11 tests on Windows.
- **Windows installer size: 182.7 MB**, under the 200 MB budget (built by `app:install`, which
  uses the same NSIS target as `npm run dist`). K-07 itself has not been run on Windows. Linux:
  AppImage 167 MB, deb 169 MB, rpm 144 MB; macOS arm64: `dmg` 176 MB, passing K-07.
- **E-UI-02 screenshots** are recorded on Linux (Fedora, KDE fonts) and macOS arm64
  (`*-linux.png`, `*-darwin.png`). The test is skipped in CI because other machines render text
  differently; re-record with
  `npx playwright test tests/e2e/a11y.spec.ts -g E-UI-02 --update-snapshots` after UI changes.

## M8: manual test pass (needs a person on each OS; deferred by the user)

The user said on 2026-11-28 not to worry about these for now.

ROADMAP M8 lists checks that need hands on a real machine. None were done; on Linux most of
them have automated stand-ins, named after each item.

- Install on a clean machine, launch, convert one file of each category. (Linux: K-08 installs
  the rpm and deb in clean containers; Linux and macOS: K-02 converts one file per engine in the
  packaged app.)
- LibreOffice download flow from a machine without it. (Linux and macOS: the real download ran in
  the slow suite; E-ENG-* run on Linux and macOS using fake packages.)
- Right-click entry with the app closed and with it open. (See "M7: right-click entry".)
- Cancel a video conversion; check no process and no partial file remain. (I-PIP and R-08
  check this automatically on Linux and macOS.)
- Fill the disk during a conversion; the job fails with a clear message. (R-13 on a 3 MB tmpfs on
  Linux.)
- Convert from a read-only folder to a chosen output folder. (I-PIP covers it on Linux and macOS.)
- File names with spaces, quotes, non-Latin characters, and a leading dash. (I-ALL-05.)
- Uninstall removes the app and the right-click entry. (K-08 for Linux packages; K-11 for Linux
  and macOS `app:install`; Windows K-09 not run; Linux packages leave the per-user entry, see
  below.)
- SPEC section 14 items 1, 2, 3 and 5 are "on all three platforms" or "on a clean machine";
  they are verified on Linux and macOS arm64, not yet on Windows.

## M7: right-click entry

- **Not tried in a real file manager.** On Linux the generated files were checked by content,
  the Nautilus script was run with 20 paths (X-LNX-03), and E-APP-06/07 check that 20 files
  from one start or 20 separate starts land in one window. Nobody clicked "Convert with
  Duckvert" in Nautilus, Dolphin or Nemo, because that needs a desktop session driven by hand.
  Manual check: install the AppImage or .deb, select 20 files in your file manager, choose
  the entry, once with Duckvert closed and once with it open.
- **Windows not run** (X-WIN-04). The registry commands are unit-tested for their content only.
- **macOS Finder not clicked by hand.** X-MAC-01 (`open-file`), X-MAC-04 (Quick Action write,
  `plutil -lint`, remove), and E-SET-05 (Settings toggle) all pass on macOS, and `automator`
  executes the generated `document.wflow` and passes multiple paths (including spaces and `$`)
  through `"$@"`. Right-clicking files in Finder itself (both with Duckvert closed and open) still
  needs a manual check.
- **Older Dolphin.** KDE Frameworks 5 reads service menus from
  `~/.local/share/kservices5/ServiceMenus/`; only the KF6 folder (`kio/servicemenus`) is written.
- **Removing the app on Linux** (deb, rpm, AppImage) cannot delete files in the user's home, so
  the entry stays until it is turned off in Settings first. (`npm run app:uninstall` does remove
  the entry of the copy it installed.) Windows' uninstaller removes it.
- **"Open With" on Windows** is not offered (see IMPLEMENTATION.md section 16); the right-click
  entry is.

## Known limits

- **Dependency audit (2026-12-17).** Production dependencies (`npm audit --omit=dev`) have 0
  vulnerabilities. In the development packaging tree, `electron-builder` 26.18.1 plus scoped
  overrides (`tar` 8.1.9, and under `app-builder-lib`: `semver` 7.8.6, `minimatch` 11.0.13,
  `@electron/asar` 4.3.4, `@electron/universal` 3.0.6, keeping `filelist` on `minimatch` 5.1.9
  and `rimraf`/`glob` on `minimatch` 3.1.5) resolved the critical `cross-spawn`, high `tar`,
  moderate `semver`, moderate `minimatch`, and `@electron/asar`/`@electron/universal` `glob`
  findings. Eight moderate findings remain, all propagating from a single unused peer-dependency
  chain: `electron-builder-squirrel-windows` 26.18.1 → `electron-winstaller` 5.4.0 → `temp`
  0.9.4 → `rimraf` 2.6.3 → `glob` 7.2.3 (GHSA-c6wh-w8c3-cv3g). `temp` 0.9.4 calls `rimraf`'s
  removed v2 callback API and `rimraf` 2.6.3 calls `glob` 7's removed callback API, so forcing
  an override on `rimraf` or `glob` would break `temp`. Upstream removed `electron-winstaller` in
  `electron-builder` v27 (currently prerelease `27.0.0-alpha.17`, disallowed by P-DEP-02 and
  unverified across platforms); revisit when stable `electron-builder` 27.0.0 releases. Full
  packaging and packaged-app tests with these overrides passed on Linux (`AppImage`, `rpm`,
  `deb`, `test:packaged`, `test:e2e:packaged`, `app:install`); Windows and macOS packaging
  verification of `electron-builder` 26.18.1 and the `tar`, `semver`, `minimatch`,
  `@electron/asar` and `@electron/universal` overrides is still needed.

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

- **A real Excel workbook is tested.** The user supplied one saved by Excel for iOS; it is kept
  in the git-ignored `tests/fixtures/local/excel-ios.xlsx` (it lists people's names) and
  U-XLS-34 reads it correctly. No Google Sheets file was found among the files supplied.
- **The specific XLSX workbooks** (`tests/fixtures/xlsx/excel-basic.xlsx`,
  `excel-1904.xlsx`, `excel-strict.xlsx`, `gsheets-basic.xlsx`; how to make each is in
  `tests/fixtures/xlsx/README.md`). Neither program runs here. U-XLS-26…29 are skipped with
  that reason, and the M5 "done when" item "XLSX fixtures saved by Excel, LibreOffice and
  Google Sheets all read correctly" is verified for LibreOffice only.
- **An XLSX the app writes opens in Excel** (M5, "checked by hand"). Checked in LibreOffice
  only (I-DAT-04). To check: convert `people.csv` to xlsx and open the result in Excel.

## Licence: offering the ffmpeg source

Duckvert is now GPL-3.0-or-later (`LICENSE`), like the bundled ffmpeg build. Anyone who shares
the installers must also offer the corresponding ffmpeg source (GPL section 6), for example by
putting the FFmpeg source tarball for the pinned version next to the installers. Not done,
because nothing has been published.
