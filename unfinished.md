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
  test run so far ran on Linux only.
