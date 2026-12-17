# Unfinished

What could not be done or verified, and why. Each entry says what is missing and what is
needed to finish it. Remove an entry when it is resolved.

## CI and Windows

Every automated suite passes on all three OSes in CI (`ci` run 50162178012, 2026-12-18): lint,
typecheck, unit, integration with LibreOffice installed (Windows: 2,065 pass, 62 skipped),
end-to-end, packaged-app end-to-end, and packaged-app tests, including X-WIN-01..07 and X-ALL-02.
The `release` job passed K-07 and K-09 (NSIS silent install and uninstall) on Windows. Still not
verified:

- **In-app updates have not replaced a real installed copy yet.** The pieces are tested (U-UPD,
  I-UPD with a local server and the real downloader, E-UPD in the app), and the real signing key
  signs and verifies, but an actual update can first happen from `v0.1.0` to a later release.
  Then check on each OS: the NSIS installer with `/S --updated --force-run` closes and restarts
  Duckvert; the macOS bundle swap and relaunch work from `~/Applications` and `/Applications`
  (and macOS does not block the replaced unsigned bundle); the AppImage swap and relaunch work.
- **After a hard kill of only Duckvert's main process on Windows, a new start can close at once.**
  On windows-latest the killed app's GPU and network processes lived on for over 15 s (and
  survived Stop-Process), and while they did, a new start handed over to them and exited
  (2026-12-17). A user whose Duckvert crashed may need to wait, or end those processes, before
  it opens again. I-PIP-04 therefore kills the whole tree on Windows. Not investigated further.
- **The LibreOffice download on Windows** (`msiexec /a` into the private folder) and the engine
  dialog end to end have not run there: E-ENG serves fake Linux `.tar.gz` and macOS `.dmg`
  packages and skips on Windows. CI installs LibreOffice with Chocolatey instead. Fedora 45 and
  macOS arm64 are verified with the real download; Ubuntu is not.
- **E-UI-02 screenshots** are skipped in CI (fonts differ between machines); see below.
- **`npm run app:uninstall` on Windows** (the uninstaller with `/S` from the script) and the
  right-click entry the first start adds have not been tried by hand. K-09 covers the NSIS
  uninstaller itself in CI.
- **The publish job's re-run path (`gh release upload --clobber`) has not run.** Publishing
  works: `v0.1.0-rc.6` and `rc.7` came out with the three installers, `SHA256SUMS` and (rc.7)
  `SHA256SUMS.sig`.
- **Ubuntu 24.04 and later may not start the AppImage.** These releases block unprivileged user
  namespaces (AppArmor), and Chromium then needs its setuid `chrome-sandbox` helper, which an
  AppImage cannot provide. The first CI run on `ubuntu-latest` (2026-12-17) showed this for the
  print helper started from `node_modules` (fixed in CI with `sysctl`, see TESTING.md section 15).
  The `.deb` makes the helper setuid when installed, so it should be fine; the AppImage and
  `app:install` on Ubuntu have not been tried. A fix might be an AppArmor profile, as other
  Electron apps ship, but `--no-sandbox` is not an option (IMPLEMENTATION.md section 19).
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
