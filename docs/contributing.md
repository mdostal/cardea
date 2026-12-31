# Contributing to Cardea

This page describes how a change gets from a branch into `dev` (decisions D11, D14, D43 and D44 in `docs/deep-dive/02-decisions-and-open-questions.md`).

## Branches and pull requests

- Branch off `dev`. `main` is for releases only; never push to it or open a pull request against it from a feature branch.
- Open one pull request per change, against `dev`. Nothing is committed to `dev` or `main` directly.
- Keep your branch current by merging: `git merge origin/dev`.
- If your branch started from another branch that has not merged yet, move it onto `dev` once that branch has merged: `git rebase --onto dev <old-base> <branch>`, where `<old-base>` is the tip of the branch you started from. This is the only rebase in the process. Pushing the result needs a force push, so agree it with the operator for that branch first.

## Before you open the pull request

1. Run `scripts/verify` (or `npm run verify`) from the repository root. It runs install, lint, typecheck, build and tests and stops at the first failure. Its test step reruns, once, only test files whose worker crashed on a signal such as SIGSEGV, never a file that failed a test; see the Development section of the README. It needs Node 24.15 or newer; if your default Node is older, set `CARDEA_NODE_BIN` to a directory holding a newer `node`.
2. Paste the tail of its output, ending in `VERIFY OK <commit> <date>`, into the pull request description.
3. Name the ticket in the pull request body as `PANT-<n>`.
4. Run `scripts/gate-summary`. It merges `origin/dev` into your branch, runs `scripts/verify` and prints the gate block for the pull request body:

   ```
   <!-- pantheon-gate -->
   GATE-PASS base=<40-char sha of origin/dev the gate ran against> head=<40-char PR head sha>
   | step | result |
   |---|---|
   | verify | pass |
   <!-- /pantheon-gate -->
   ```

   Push the merge it made, then paste the block into the body. The block goes stale when `dev` moves or you push again: re-run `scripts/gate-summary` and replace the block.
5. Save the body to a file and run `scripts/check-pr-body <body-file>`. It passes only when the body names a `PANT-<n>` ticket and carries one `GATE-PASS` block whose head equals your local `HEAD`, whose base equals `origin/dev` (fetch it first) and whose `verify` row is `pass`. It reads only the file and your local git; it calls no network. The check is the shared `check-pr-body` from [dostal-tools](https://github.com/mdostal/dostal-tools), pinned as a dev dependency.

## Tests never take over the desktop

`scripts/verify`, the gate and every builder run without opening a window or taking focus, even when a desktop is present. A test that needs a visible window runs only when you set `CARDEA_DESKTOP_TESTS=1` yourself; otherwise it is skipped. `test/boundary/no-desktop-takeover.test.ts` fails when a test looks for a desktop or launches a headed browser without checking that flag, and when anything the Meet joiner starts could inherit the desktop's `DISPLAY`, Wayland, X authority, session bus or sound server. The real-Chrome meeting join test needs no desktop: it runs on Cardea's hidden display (gamescope headless or Xvfb) in its own verify step, `hidden-chrome` (`npm run test:hidden-chrome`), with one worker and only after that boundary test passes. Without a browser or a display program on the machine the step is skipped and says what to install.

## How a pull request merges

- On merge, the Pantheon gate pulls the branch, runs the registered gate steps against the current `dev` and writes the gate summary into the pull request.
- A reviewer agent posts a verdict. The Pantheon review closer merges, with a merge commit, only after an approved verdict and a passing, current gate block (base equal to the current `origin/dev`, head equal to the pull request head).
- A current gate block is the gate result. The reviewer reviews the diff and gives its verdict without running the full `scripts/verify` again; it may run the tests of the files the pull request touches. A full run on a busy reviewer host times out on load and proves nothing about the change.
- When the block is missing or stale (its base is not the current `origin/dev`, or its head is not the pull request head), the reviewer posts `GATE-RERUN-NEEDED: gate block stale` and the gate lane refreshes it. A stale block is not a reason to send the change back.
- The operator never merges. Authors never merge their own pull requests.

## No GitHub Actions and no GitHub-side enforcement

There is no GitHub Actions: no `.github/workflows` directory, no CI checks, and a test fails if a workflow file appears. All checks run locally through `scripts/verify` and through the Pantheon gate.

There is also no GitHub-side enforcement. Branch protection is unavailable on this plan (D14), so GitHub will accept a direct push to `dev` or `main` from anyone with write access. What keeps those branches clean is convention, the review closer being the only merger, and the local hooks below.

## Local hooks

Install them once per clone:

```
npm run hooks:install
```

This sets `core.hooksPath` to `scripts/hooks`. The `pre-push` hook refuses any push to `dev` or `main`, and for any other branch runs `scripts/verify` and refuses the push if it fails.

The hooks are bypassable. They are not installed on a fresh clone, `git push --no-verify` skips them, and anyone can change `core.hooksPath`. They are a convenience that catches mistakes, not a control.

## Secrets and shell history

Never pipe answers that contain a secret into a command (for example `echo "$TOKEN" | cardea ...` or `printf 'key\n' | ...`). The command line is saved in your shell history, where the secret stays in plain text. Enter secrets at the interactive prompt, or point the command at a file (`*_FILE` options) with permissions only you can read.

## Timed read-through

Before a milestone or README rewrite lands, someone who did **not** write the README runs a timed read-through on a fresh clone:

1. Start from a fresh clone of the branch on a machine with Node 24.15 or newer, with no prior `CARDEA_HOME`.
2. Start a stopwatch before running `git clone`.
3. Follow the README's Quickstart and First run sections as written until `cardea receptionist list` shows the new receptionist and `cardea start` reaches a running receptionist.
4. Stop the stopwatch when the receptionist is listed (target: under 10 minutes / 600 seconds from clone to a listed receptionist).
5. Record the elapsed time (in seconds) and every stumble, unclear step, or friction point in the pull request description.

## End-to-end tests of the built program

A test that runs the built `cardea` program (`cardea start` on a test home, with fake carrier, model, tunnel, speech and calendars) uses the test provider pack: one test-only switch, `CARDEA_TEST_PACK`, refused on any home that is not marked as a test home. See [the test provider pack](testing/test-pack.md).

## Manual checks

Some things are checked by hand and recorded in the pull request where a story asks for it:

- `npm run hooks:install && git push origin HEAD:dev` is refused by the pre-push hook (B1.9). Paste the refusal into the pull request.
- `scripts/verify` passes from the repository root with `TMPDIR` set to a scratch directory outside the repository, and its tail is in the pull request.
- `scripts/check-pr-body <body-file>` passes on the final pull request body.
- The diff holds no personal data, real names, client domains, host paths or secrets (`npm run scan` checks the files; read the diff as well).
- No `.github/workflows` directory exists.
- Fresh-clone standalone walkthrough (no Pantheon services): from a fresh clone with `TMPDIR` and `CARDEA_HOME` set outside the repository, run `npm ci`, `npm run verify`, `cardea init`, `cardea receptionist add`, and `cardea start` (see [Timed read-through](#timed-read-through) above for the README timed read-through procedure).

## Live checks and the release gate

Some behaviour can only be proven against real providers: a phone call, a meeting, a phone installing the app. `docs/live-checks.yaml` lists each such check with its status (`passed`, `failed` or `not_run`), the date it was run and where the evidence is. A behaviour counts as working only when a scripted test proves it end to end; a check stays `not_run` until someone runs it live and records the evidence.

- `npm run docs-check` fails when release notes (`CHANGELOG.md`, `RELEASE_NOTES.md` or `docs/release-notes/*.md`) promise a behaviour whose check has not passed, unless the same item says "not proven live".
- `npm run release:gate` (also run by `scripts/release-dry-run`) checks the ledger and `docs/research/persona-sim/blockers.yaml`, the persona findings that blocked a persona. On a release version (no `-dev` part, or with `--release`) it fails while one of those findings is open and not accepted by the operator, or while release notes are missing or overclaim. On a `-dev` version it lists what would block a release and passes. Only the operator fills in `accepted`.
