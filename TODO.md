# TODO

## Not verified yet

- **`release.yml` after the clean-up.** Its packaged tests now start through the `XVFB` variable, like
  those in `ci.yml`, which passed. Start `release` once by hand (it does not publish) before the next tag.
- **A real in-app update on Windows and Linux.** On macOS a build with the 0.1.4 updater updated itself
  from GitHub; on the other two only `K-12` and `I-UPD-01` cover it.

## Known bugs

- Convert's "Cancel all" also cancels jobs of Compress and PDF tools, and its "Clear finished" removes
  their finished jobs, so those rows lose their status, Details and Retry.
- When sharp writes the output (seen with TIFF) and the disk is full, the job fails with `internal`
  instead of `disk-full`.
- A job cancelled during set-up ends as `failed` instead of `cancelled` when the set-up then fails.
- Compress does not say when the file list was cut at 5,000, and does not announce a finished batch.
- `U-WRK-08` and `U-LO-08` each failed once on a machine under heavy load (fixed waits of 20 and 10 ms).
