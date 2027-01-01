# TODO

- Record the macOS screenshots of PDF tools with files again
  (`tests/e2e/a11y.spec.ts-snapshots/pdf-tools-{light,dark}-files-darwin.png`): the Merge list now
  shows a picture of each PDF. They can only be recorded on a Mac, with
  `npx playwright test tests/e2e/a11y.spec.ts -g E-UI-02 --update-snapshots`. CI skips this test, so
  nothing fails meanwhile.
