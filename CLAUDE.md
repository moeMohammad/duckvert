# CLAUDE.md

@AGENTS.md

## Claude-specific notes

- `AGENTS.md` above is the single set of project rules. Add new rules there, not here, so
  every agent sees the same thing.
- Before writing code for a milestone, read the matching sections of
  `docs/IMPLEMENTATION.md` rather than inferring contracts from neighbouring files.
- After every change: update the affected docs and run `npm run app:install` (it builds,
  packages and reinstalls the app for this user so it appears in the app menu). Do not add a
  package without asking the user first. Both rules are spelled out in `AGENTS.md`.
- To see a change working, run the app (`npm run dev`) or the relevant integration test.
  Passing type checks alone does not show that a conversion works.
- Integration tests that need LibreOffice skip when it is absent. Report skipped tests as
  skipped, not as passed.
