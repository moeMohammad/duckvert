# Roadmap

Milestones in build order. Each ends in something that runs and is tested. Do not start a
milestone before the previous one meets its "done when" list.

Current milestone: **M8**. M0–M7 are done. Every automated suite passes in CI on Linux, Windows
and macOS (arm64) (2026-12-25), including installers, in-app updates (`K-12`), Windows
`E-ENG-01..07`, clean-runner LibreOffice downloads on Ubuntu and Windows, and real Excel /
Google Sheets XLSX fixtures (`U-XLS-26..29`); `v0.1.0` was the first release on GitHub, with
in-app updates; `v0.1.4` is the latest.
M8's "done when" (SPEC.md section 14) still needs the manual pass on each OS. The
HEIC routes pass with a real phone photo on Linux, and in the test suite with a synthetic one.

M0 (scaffold), M1 (core pipeline with images), M2 (video, audio, GIF), M3 (LibreOffice), M4 (PDF
tools), M5 (markup and data), M6 (Compress and max file size) and M7 (right-click integration) are
finished; their task lists are in the git history.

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
