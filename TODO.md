# TODO

## Not verified yet

- **`release.yml` after the clean-up.** Its packaged tests now start through the `XVFB` variable, like
  those in `ci.yml`, which passed. Start `release` once by hand (it does not publish) before the next tag.
- **A real in-app update on Windows and Linux.** On macOS a build with the 0.1.4 updater updated itself
  from GitHub; on the other two only `K-12` and `I-UPD-01` cover it.
