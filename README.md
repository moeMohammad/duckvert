# Duckvert

A desktop app that converts and compresses files on your own machine. Nothing is uploaded.

**Status:** version 0.1.6. Every automated test suite — including installers, in-app updates,
real LibreOffice downloads and Excel/Google Sheets XLSX fixtures — passes on Linux, Windows
and macOS (Apple Silicon) in CI.

## What it does

- **Convert** images, video, audio, Office documents, PDFs, Markdown/HTML and data files
  (CSV, JSON, YAML, XML, XLSX)
- **Compress** images, video, audio and PDFs, by level or to a maximum file size
- **PDF tools**: merge (in any page order), split, images → PDF, PDF → images
- **Right-click → Convert with Duckvert** in the file manager
- Runs on Linux, Windows and macOS (Apple Silicon)

Office conversions use LibreOffice. If it is not installed, the app offers to download a
private copy the first time it is needed.

## Documentation

| Document | Contents |
|---|---|
| [SPEC.md](SPEC.md) | What the product does and what is out of scope |
| [docs/CONVERSIONS.md](docs/CONVERSIONS.md) | Every supported conversion, its engine and options |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Processes, data flow, security model, design decisions |
| [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) | Contracts, repository layout, algorithms, packaging |
| [docs/XLSX-LIBRARY.md](docs/XLSX-LIBRARY.md) | Specification of the in-house ZIP and XLSX library |
| [docs/TESTING.md](docs/TESTING.md) | The test plan: every required test, by ID |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Milestones and acceptance checks |
| [AGENTS.md](AGENTS.md) | Rules for coding agents (and a good summary for humans) |
| [SECURITY.md](SECURITY.md) | How to report a vulnerability privately |

## Development

Requires Node.js 24 and npm.

```
npm install     # installs dependencies and fetches ffmpeg for your platform
npm run dev     # start the app
npm test        # unit tests
npm run dist    # build an installer for your platform
npm run app:install    # build and install for your user account
npm run app:uninstall  # remove it again
```

## Installing from source

`npm run app:install` builds the app, packages it and installs it for the current user, so
Duckvert shows in the app launcher and menus like any installed program. No administrator
rights are needed. Run it again after every change to update the installed copy, then restart
Duckvert. `npm run app:uninstall` removes it, together with the right-click entry it added.
The first `npm install` needs the internet (packages, Electron and ffmpeg); after that,
building and installing work offline.

| | Linux | Windows | macOS (Apple Silicon) |
|---|---|---|---|
| Needs | Node.js 24, npm | Node.js 24, npm | Node.js 24, npm |
| Packaged as | Unpacked app (`electron-builder --dir`) | Per-user NSIS installer, run silently | `Duckvert.app` (`electron-builder --dir`) |
| Installed to | `~/.local/opt/duckvert` | `%LOCALAPPDATA%\Programs\duckvert` | `~/Applications/Duckvert.app` |
| Shows in | App menu and launcher, through `~/.local/share/applications/duckvert.desktop` and icons in `~/.local/share/icons`; "Open With" for every supported type; a `duckvert` command when `~/.local/bin` exists | Start menu, and Settings → Apps (which can also uninstall it) | Launchpad and Spotlight; in Finder under your home folder's Applications folder |
| Right-click entry | Added on first start for Dolphin, Nautilus and Nemo | Added on first start ("Convert with Duckvert" for any file) | Added on first start as a Quick Action |
| If Duckvert is running | Keeps the old version until restarted | The installer closes it; start it again | Keeps the old version until restarted |
| Notes | Some desktops need a log out and back in before a new menu entry appears | SmartScreen does not prompt for an installer you built yourself | A copy built on the same Mac has no quarantine flag, so Gatekeeper does not block it |

Commands run in a normal terminal: PowerShell or Command Prompt on Windows, Terminal on macOS.
Both `app:install` and `app:uninstall` are verified on all three platforms in CI (`K-11`).

## Downloading

Installers are on the repository's GitHub Releases page, one per platform:

| Platform | File |
|---|---|
| Windows 10/11 x64 | `Duckvert-<version>-x64.exe` (per-user installer, no admin rights) |
| Linux x64 | `Duckvert-<version>-x86_64.AppImage` |
| macOS 13+ (Apple Silicon) | `Duckvert-<version>-arm64.dmg` |

`SHA256SUMS` lists each file's checksum (`sha256sum -c SHA256SUMS --ignore-missing`). The
FFmpeg source tarballs for the bundled GPL builds are attached beside the installers.

### Updating

Duckvert checks GitHub for a new release when it starts and every few hours (Settings →
Updates turns this off; "Check now" is always there). When one is out, a banner offers
**Update and restart**: the app downloads the installer for your system, checks it against the
release's signed checksum list, installs it and restarts. This works for the Windows installer,
the macOS app in Applications (or another folder you can write to) and the Linux AppImage. A
copy installed another way (rpm, deb, built from source) shows the download page instead.
Nothing about you or your files is sent.

Maintainers: bump `version` in `package.json`, commit, push, and wait for `ci` to pass. Then push
a matching tag (`git tag v0.2.0 && git push origin v0.2.0`). The `release` workflow checks that
`ci` passed for that commit, builds and tests the installers on all three platforms and publishes
the release.

## Installing unsigned builds

The installers are not code-signed.

- **Windows:** SmartScreen shows "Windows protected your PC". Choose More info → Run anyway.
- **macOS:** the first launch is blocked. Open System Settings → Privacy & Security and
  choose Open Anyway.
- **Linux:** make the AppImage executable (`chmod +x`). Without FUSE, run it with
  `--appimage-extract-and-run`. On Ubuntu 24.04 and later, AppArmor blocks unprivileged user
  namespaces by default, which prevents an AppImage's Chromium sandbox from starting; install a
  `.deb` built from source (`npm run dist`), which sets up the `chrome-sandbox` helper, or add
  an AppArmor profile for the AppImage (Duckvert never disables Chromium's sandbox with
  `--no-sandbox`):

  ```
  abi <abi/4.0>,
  include <tunables/global>

  profile duckvert-appimage /path/to/Duckvert-*.AppImage flags=(unconfined) {
    userns,
  }
  ```

  Save it under `/etc/apparmor.d/duckvert-appimage` and reload AppArmor
  (`sudo systemctl reload apparmor`). An rpm or deb built from source (`npm run dist`) also
  works.

The right-click entry ("Convert with Duckvert") is added when the installed app first starts
and can be turned off in Settings. The Windows uninstaller removes it; on Linux, turn it off in
Settings before removing the package, because a package cannot delete files in your home folder.
Settings → About lists every bundled third-party component with its licence.

## Third-party engines

ffmpeg (GPL build), libvips via sharp, PDFium, pdf-lib, and LibreOffice (downloaded
separately, MPL).

## Licence

Duckvert is licensed under the GNU General Public License, version 3 or later (see `LICENSE`),
the same licence as the bundled ffmpeg build. Each GitHub Release attaches the corresponding
FFmpeg source tarballs beside the installers (GPL-3.0 section 6); `engines.lock.json` and
`out/licenses.txt` name the exact builds and source archives.
