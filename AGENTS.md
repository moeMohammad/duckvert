# AGENTS.md

Instructions for coding agents working in this repository.

## What this is

Duckvert is an Electron desktop app (Linux, Windows, macOS arm64) that converts and
compresses files locally: images, video, audio, Office documents, PDFs, and text/data files.

**Status: in development.** M0 (scaffold), M1 (core pipeline with images), M2 (video,
audio, GIF), M3 (LibreOffice), M4 (PDF tools), M5 (markup and data), M6 (Compress and max
file size) and M7 (right-click integration) are done on Linux, Windows and macOS (arm64). M8
(polish and release) is built and every automated suite passes in CI on Linux, Windows and
macOS (arm64), including installers (`K-01..12`), Windows `E-ENG-01..07`, and clean-runner
LibreOffice downloads; `v0.1.0` was the first release, with in-app updates; `v0.1.4` is the
latest. Its "done when" still needs a manual pass on each OS. CI (`.github/workflows/ci.yml`)
runs on pushes to `main` and on pull requests. See "Current milestone" in `docs/ROADMAP.md`
and `TODO.md` for remaining work. When a milestone is finished, update the "Current milestone"
line there and this paragraph.

## Read before changing anything

| File | Read it when |
|---|---|
| `SPEC.md` | Deciding what the product should do, or whether something is in scope |
| `docs/ARCHITECTURE.md` | Touching process boundaries, the queue, engines or security |
| `docs/IMPLEMENTATION.md` | Writing any code: it defines the contracts, file layout and algorithms |
| `docs/CONVERSIONS.md` | Adding or changing a format, route or option |
| `docs/XLSX-LIBRARY.md` | Touching the in-house ZIP or XLSX code |
| `docs/TESTING.md` | Writing any code: it lists the tests each module and milestone must have |
| `docs/ROADMAP.md` | Choosing what to build next and what "done" means |

The docs are the source of truth. If the code must differ from them, change the doc in the
same change and say why. Do not let them drift (see "After every change").

## Commands

Available once M0 is complete:

```
npm install               # also fetches ffmpeg/ffprobe for this platform
npm run dev               # run the app with hot reload
npm run typecheck
npm run lint              # npm run lint:fix to apply fixes
npm test                  # unit tests (node --test)
npm run test:integration  # converter tests against real engines
npm run test:e2e          # Playwright against the built app
npm run test:packaged     # checks on the electron-builder output (after --dir or dist)
npm run fixtures          # generate test fixtures into tests/fixtures/generated
npm run build             # production build (app:install runs it)
npm run dist              # installer for the current platform
npm run app:install       # build and install the app for this user (menus, launcher)
npm run app:uninstall     # remove that installed copy
```

Use npm. Do not introduce pnpm, yarn or bun.

## After every change

These three steps are part of the change, not follow-up work. A change is not finished
until all three are done, whether it came from a roadmap item or from a request in conversation.

1. **Update the docs.** Whenever something is implemented, or a decision or behaviour
   changes, edit every document it affects in the same change:

   | What changed | Update |
   |---|---|
   | What the product does, scope, user-visible behaviour | `SPEC.md` |
   | A format, route, option, default or limit | `docs/CONVERSIONS.md` |
   | A contract, type, file location, algorithm, command or dependency | `docs/IMPLEMENTATION.md` |
   | A process boundary, data flow, security rule or design decision | `docs/ARCHITECTURE.md` |
   | The ZIP or XLSX code, or anything learned from a real workbook | `docs/XLSX-LIBRARY.md` |
   | A test added, removed or changed in meaning; a new behaviour that needs a test | `docs/TESTING.md` |
   | Milestone progress or a "done when" item | `docs/ROADMAP.md` |
   | A rule for agents, a command, the project status | `AGENTS.md` |
   | Install or usage instructions | `README.md` |

   Search the docs for the old name or value; the same fact often appears in more than one file.

2. **Rebuild and reinstall the app on this machine.** Run `npm run app:install` and confirm it
   succeeds. It runs `npm run build`, packages the app and installs it for the current user,
   so the installed Duckvert in the app launcher and menus always matches the code. The same
   command works on every supported OS; what it does differs:

   | OS | Packages with | Installs to | Then |
   |---|---|---|---|
   | Linux | `electron-builder --dir` | `~/.local/opt/duckvert`, plus a desktop entry and icons in `~/.local/share` | Tell the user to restart Duckvert if it was running |
   | Windows | `electron-builder --win nsis` | Runs `dist/Duckvert-<version>-x64.exe /S`: per-user, `%LOCALAPPDATA%\Programs\duckvert`, Start menu | The installer closes a running Duckvert; tell the user to start it again |
   | macOS | `electron-builder --dir` | `~/Applications/Duckvert.app` | Tell the user to restart Duckvert if it was running |

   CI tests the code but does not install it, so this step stays local. Do not leave the
   working tree in a state that does not build. If the build or install fails, fix it before reporting the work as done; if it cannot
   be fixed, say so and show the error. Never use `sudo` or an administrator prompt for it.
   Install instructions for people are in README.md, "Installing from source".

3. **Report what was done.** Say which docs were updated and that the build and install passed. If a
   step was skipped, say which and why.

Anything that cannot be done or verified goes into `TODO.md` at the repository root,
with the reason.

## Dependencies

The user wants as few third-party packages as possible. Treat every dependency as a cost.

- **Default answer is no.** Write it in-house using Node.js, Electron/Chromium and the
  engines the app already ships (ffmpeg, LibreOffice).
- A package is acceptable only when it meets all three tests in `docs/IMPLEMENTATION.md`
  section 1: the platform cannot do it, writing it would be large or risky (a codec, a
  format parser with a long specification, security-sensitive code), and it is maintained,
  permissively licensed and light on transitive dependencies.
- **Ask the user before adding, replacing or major-upgrading any package**, including
  build and test tools. Explain what it is for, why it cannot be in-house, and what it pulls in.
- The approved list is in IMPLEMENTATION.md section 1, along with the list of things
  deliberately written in-house (styling, icons, state, validation, logging, CSV, ZIP, XLSX,
  format detection, tests). Do not reintroduce a package from the "avoided" column.
- When a task seems to need a new package, first check the platform: `<dialog>`, the
  Popover API, `fetch`, `node:test`, `node:crypto`, `node:zlib`, `node:util.parseArgs`,
  `structuredClone`, `Intl`, and ffmpeg cover more than expected.
- Removing a dependency by replacing it with a small local module is welcome.

## Hard rules

1. **Process boundaries.** The renderer never touches Node or Electron APIs; it calls
   `window.api`. Main never runs a conversion. Runners (`src/converters/*/run.ts`) are
   imported only by the worker. Descriptors import only from `src/shared`. The full
   import table is in IMPLEMENTATION.md section 2.
2. **Never use a shell.** Start processes only through `src/converters/lib/spawn.ts` with
   an argument array. No `shell: true`, no `exec`, no string-built commands. File names are
   untrusted input.
3. **Source files are read-only.** Never modify, move or delete a user's input file.
4. **Runners write only inside their staging folder.** Main alone chooses final names and moves files.
5. **Validate every IPC payload** in main with a guard from `src/shared/validate.ts`. Add
   new channels to `src/shared/ipc.ts` first; preload and main are typed from it.
6. **No network access** except the LibreOffice download (only URLs in `engines.lock.json`,
   verified by SHA-256) and the updater (GitHub's release API for this repository, and only
   files listed in the release's `SHA256SUMS`, whose Ed25519 signature must match the key in
   the app; IMPLEMENTATION.md section 23). No telemetry or remote assets.
7. **Do not weaken the security settings** in IMPLEMENTATION.md section 19. If a task seems
   to need it, stop and ask.
8. **Tests come from the plan.** `docs/TESTING.md` lists every required test by ID. Write
   the tests for the module you are building, put the ID in the test name, and add new IDs
   to the plan when you add behaviour. Every route has an integration test that converts a
   real fixture and inspects the output.
9. **No per-converter UI code.** Options are declared as `OptionField[]` in the descriptor
   and rendered by the generic form. If a new kind of control is needed, add a field kind.
10. **User-facing text** goes in `src/renderer/src/lib/messages.ts`, in plain language. Raw
    engine output belongs in the "Details" log.

## Adding a conversion

1. Add the format to `src/shared/formats.ts` if it is new.
2. Add the route to a descriptor, or create `src/converters/<id>/descriptor.ts` and `run.ts`
   and register them in `descriptors.ts` and `runners.ts` (through `lazyRunner`, so its
   libraries load only when a job needs them).
3. Declare its options in the descriptor. Use the key `maxBytes` for a size limit.
4. Add a fixture (under 100 KB) via `scripts/make-fixtures.mjs` and an integration test.
5. Update `docs/CONVERSIONS.md`.
6. Run typecheck, lint, unit and integration tests, then `npm run app:install`.

## Code style

- TypeScript strict. No `any`; use `unknown` and narrow. No non-null assertions on external data.
- Biome formats and lints; do not hand-format against it.
- Named exports. One converter per folder. Files in kebab-case.
- Throw `ConvertError(code, message)` for expected failures; codes are listed in `src/shared/jobs.ts`.
- Comments explain why, not what. No commented-out code.
- Erasable TypeScript syntax only in every `.ts` file under `src` (no `enum`, no parameter
  properties, no path aliases), with `.ts` extensions on relative imports, so `node --test`
  can run the files directly. `.tsx` files hold React components only.
- Styling is plain CSS with the variables in `styles/tokens.css`. Use native elements
  (`<dialog>`, `<select>`, `<details>`, `<progress>`) before building a custom control.

## Platform notes

- Code must work on Linux, Windows and macOS. Use `node:path`, never join paths by hand.
  Never assume `/tmp`, a drive letter or case-sensitive names.
- Text files are LF on every OS (`.gitattributes`); Biome fails on CRLF. A Windows checkout
  made before `.gitattributes` existed still has CRLF files: with a clean tree, run
  `git rm --cached -r . && git reset --hard` once to rewrite them.
- Branch on platform inside `platform-*.ts` or `shell-integration/<os>.ts` files, not inline
  across the codebase.
- Paths that belong to one OS (a macOS bundle, a Linux data folder, a Windows install dir) are
  built with `path.posix` or `path.win32`, not the host's `path`, so their unit tests give the
  same result on every OS (see `candidates.ts`, `macos.ts`, `linux.ts`).
- Kill process trees, not single PIDs (LibreOffice and ffmpeg both spawn children).
- IMPLEMENTATION.md section 22 lists design points that are unverified. When your work
  touches one, test it on the real platform and correct the doc.

## Definition of done

- Typecheck, lint, unit and integration tests pass locally.
- The docs are updated and `npm run app:install` succeeds (see "After every change").
- No dependency was added without the user's approval.
- New behaviour has tests; a bug fix has a test that failed before the fix.
- The tests `docs/TESTING.md` section 16 requires for the milestone exist and pass. Report
  passed, failed and skipped counts, and name every skipped test with its reason.
- The milestone's "done when" items you claim are actually checked, not assumed. If
  something could not be verified (for example, on an OS you cannot run), say so explicitly.

## Git

- Commit in small steps as you work, so any step can be undone on its own. One commit per
  coherent piece: a module with its tests, a converter, a fix, a doc update that goes with
  the code. Do not save everything up for one commit at the end of a milestone.
- Commit only a working state: typecheck, lint and the tests for what you touched pass.
  If you must checkpoint something unfinished, say so in the subject (`WIP: …`).
- Imperative subjects that say what changed ("Add WebP quality search"). Include the docs
  a change affects in the same commit as the code.
- To undo, use `git revert` for commits already pushed, and `git reset` or `git restore`
  only for your own local, unpushed work. Never force-push, never rewrite pushed history,
  never discard changes you did not make.
- Do not push unless the user has said to. The remote is `origin` on GitHub, branch `main`.
  Pushing to `main` starts the `ci` workflow on Linux, Windows and macOS. Pushing a `v*` tag
  starts `release`, which builds on all three and publishes a public GitHub Release; never
  push a tag unless the user asks for a release. To release: bump `version` in `package.json`,
  commit, push `main` and wait for `ci` to pass on that commit, then `git tag v<version>` and
  `git push origin v<version>` (the tag must match the version or the workflow fails). `release`
  refuses a commit `ci` has not passed, because it relies on those tests instead of repeating
  them; if the tag went up too early, re-run the workflow once `ci` is green. `release` can also be started by hand to build without
  publishing (see `.github/workflows`). The publish job signs `SHA256SUMS` with the
  `UPDATE_SIGNING_KEY` secret; without it, or with a key that does not match the one in the
  app, the release fails, because installed copies would refuse the update. Pushing a stable
  tag (no `-`) offers the update to every installed copy within hours.
- When CI fails on one OS only, do not push guesses to `main` to see what happens: each push costs
  about an hour of runner time. Push a branch and run the failing files there with
  `gh workflow run try.yml --ref <branch> -f os=windows-latest -f files=<test file>` (add
  `-f libreoffice=true` for Office tests), and push to `main` once that passes.
- GitHub enforces some of this. The "Protect main" ruleset rejects force-pushes to and
  deletion of `main`, with no bypass. Secret scanning push protection rejects a push that
  contains a recognised secret. If a push is blocked, remove the secret from the commits;
  do not bypass the block.
- Never commit `resources/bin/`, `out/`, `dist/`, downloads or generated fixtures over 100 KB.
