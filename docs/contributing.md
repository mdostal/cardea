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
5. Save the body to a file and run `scripts/check-pr-body <body-file>`. It passes only when the body names a `PANT-<n>` ticket and carries a `GATE-PASS` block whose head equals your local `HEAD` and whose `verify` row is `pass`. It reads only the file and your local `HEAD`; it calls no network.

## Tests never take over the desktop

`scripts/verify`, the gate and every builder run without opening a window or taking focus, even when a desktop is present. A test that needs a visible window runs only when you set `CARDEA_DESKTOP_TESTS=1` yourself; otherwise it is skipped. `test/boundary/no-desktop-takeover.test.ts` fails when a test looks for a desktop or launches a headed browser without checking that flag, and when anything the Meet joiner starts could inherit the desktop's `DISPLAY`, Wayland, X authority, session bus or sound server. The real-Chrome meeting join test needs no desktop: it runs on Cardea's separate display (gamescope headless or Xvfb) in its own verify step, `display-chrome` (`npm run test:display-chrome`), with one worker and only after that boundary test passes. Without a browser or a display program on the machine the step is skipped and says what to install.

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

## Security checks

`npm run audit:security` runs every security check in one go; `scripts/verify` runs the same checks as steps.

- **`npm run security:lint`** keeps sensitive behaviour in the files that were reviewed for it. The rules are in `scripts/security-rules.mjs`: service units and start-at-login agents, shell start-up files, key files, the secrets file by name, a download piped into a shell, text run as code, shell programs passed as one string, other users and firewall tools, browser switches, switched-off certificate checks, download-then-run, long encoded runs and weak hashes. A hit is allowed only in a file that `scripts/security-allow.json` lists for that rule. Each entry needs a `reason`, the date it was `reviewed` and a date it `expires` (at most 370 days later). The run fails on an expired entry, on an entry that matches no file, and on a rule that no longer hits in the files of its entry.
- If the lint refuses your change, first see whether the behaviour belongs in a file that is already listed (the service-manager module, the installer, the key reader). Add a file to the list only when it really is a new reviewed place, and say why in `reason`. Never split, encode, rebuild or respell a string to get past a rule. The section [When a wording may change](#when-a-wording-may-change) says when a sentence may be written differently.
- **Service files and service-manager commands live in one module**, `apps/receptionist/src/service-manager/`: the text of every unit file (`units.ts`), every command as a builder that returns an argument list (`commands.ts`), and the macOS start-at-login agent (`mac-agent.ts`). Its `index.ts` says what is written, where, and which command removes it; keep that header true when you change the module. Other source files import the builders (`userService.restart(unit)`, `writeConfigFile(path)`) and never spell a command. Tests do the same, with the helpers in `apps/receptionist/test/support/service-words.ts`; the exact text is pinned once, in `apps/receptionist/test/service-manager/`, and `test/support/fake-host.ts` is the one stand-in that reads it as a host would. The rule does not match the bare name of the service manager: that name is also the value of the service-kind setting.
- **`npm run security:archive`** is a second check with other rules and no allow list (D262). It applies ten gate rules, also in `scripts/security-rules.mjs`, to exactly the files `git archive` exports, which is what a release is packed from and what a person gets as the download zip (it reads the source; the compiled program that a signed release archive adds is not read): start-at-login and unit folders and enabling a unit, a download piped into a shell, hosts that take anything from anyone (chat-bot and webhook endpoints, paste sites, throwaway tunnels), an internet address written as numbers, the places keys and passwords are kept, text that tells an AI reader to drop its instructions, a phone number that is not one of the reserved example numbers, words that mark a text as not meant for the reader, a character that does not show, and an order to whoever reads the text to leave its rules aside. Every hit is printed as `path:line rule`. These are text patterns of the kind static security scanners use, so a clean result says the text is not in the archive; it does not say Cardea has no such behaviour, which `SECURITY.md` lists. The honest way to clear a hit is to take the behaviour out of what ships, or to change what really happens. Never respell the text. A sentence that was misread may be rewritten, and a detector may be listed, only as the next section says. `npm run security:archive -- <commit>` reads another commit, and `-- --root <folder>` reads an unpacked zip. From 0.1.3 the check judges: a hit fails the `security-archive` step of `scripts/verify` (which the push hook runs), and `scripts/release-sign.mjs` refuses to sign a tag whose archive has one. `-- --report` prints the counts without judging. The same ten rules also run in `npm run security:lint`, with the allow list, because tests, fixtures and planning records hold such lines on purpose; an entry that lists one of them for a file the archive holds is itself refused.
- The lint judges (D261): a hit in a file that is not listed fails `npm run security:lint`, the `security-lint` step of `scripts/verify` and the commit hook (`scripts/hooks/pre-commit`, on the staged lines). `npm run security:lint -- --report` prints the counts per rule and per folder without judging; put them in the pull request when you add an entry.
- **Starting another program is limited to a list of files.** `biome.json` refuses `node:child_process` everywhere except the files under `overrides`: the product files by name, the scripts by name, and the test folders. Use a helper that is already there when one fits (`localShell()` and `sshShell()` in `apps/receptionist/src/where/host.ts`, the builders of the service-manager module). To add a product file, add it to `overrides`, add its row to the table in `docs/security/what-cardea-changes.md` (what it starts and when), and say why in the pull request; `test/scripts/process-register.test.ts` keeps the list, the table and the code the same, and fails on a listed file that no longer starts anything.
- **The outside tools.** `npm run audit:security` also runs `shellcheck -x -S warning` on every tracked shell script, `hadolint` on the container files, `gitleaks` on a copy of the tracked files and `semgrep` with the community rule packs. A tool that is not installed is reported as skipped. `CARDEA_REQUIRE_SECURITY_TOOLS` makes a missing tool a failure: `all`, or the tools by name. The merge gate names the tools its host has.
- **A release archive leaves out what only a developer reads.** `.gitattributes` marks the planning folder, the tests, the recorded research runs and the coding-agent settings `export-ignore`, so `scripts/release-sign.mjs` and the archive GitHub makes for a branch or tag do not hold them; a clone still has everything. The build reads two things from the planning folder, the brand tokens and the logo, and those stay in. Product code and build scripts must not read a left-out folder: `test/scripts/release-archive.test.ts` checks it. The one exception is the test pack (`apps/receptionist/src/testing/pack.ts`), which is off unless `CARDEA_TEST_PACK` is set and runs from a clone.
- **`npm run lockfile:check`** reads `package-lock.json` without the network: every package comes from the npm registry with an integrity hash, and the packages that ship an install script are exactly the reviewed list in the script. `.npmrc` sets `ignore-scripts=true`, so no dependency runs code at install time.
- **Biome** has its security rules switched on in `biome.json` (no `eval`, no raw HTML, no script URLs, no SQL built by interpolation). Suppress one only on the line, with the reason.
- **Keys and tokens have one reader each.** The operator's SSH public key is never looked for: the operator hands it over, and `apps/receptionist/src/where/operator-key.ts` is the one place that checks it (one Ed25519 public key line, or it is refused). A script that needs the operator token of a home it made asks `scripts/lib/operator-token.mjs`, which uses the product's own reader; a shell script uses `cardea token show --header-file <path>`. A test that needs the secrets file of a home takes its name and path from `apps/receptionist/test/support/secrets-file.ts`. Do not spell these file names out in a new place.
- **Test stand-ins do not look like real keys.** Use a value such as `test-key-not-real`, never a provider's own prefix. `.gitleaks.toml` lists, by exact string, the published test vectors and the few stand-ins a secret scanner would otherwise report; `gitleaks dir . --config .gitleaks.toml` should find nothing.
- **The installers are not in this repository.** `install`, `install-server`, their rehearsal, their test image and their tests live in the companion repository (`cardea-ops`, `scripts/installers/` and `test/installers/`), which runs those tests itself. Each release publishes the two installers as readable files. This repository names the two a release ships with in `release-files.sha256` (`<sha256>  <name>` per line, as `sha256sum -c` reads it); the file is in the signed release archive, and an installer is used only when it is the named file: `install-server` by Cardea when it installs a server it has just rented, `install` by the server installer. When an installer changes, write the new checksums into that file in the same release: `cardea-ops` has a test that fails while the two differ.
- **Installers pin what they download.** Both installers and the test server image name one Node version with its SHA-256 (a test in `cardea-ops` keeps the three equal). To move to a new Node, take the hashes from that version's `SHASUMS256.txt` on nodejs.org and change all three there. Shell scripts pass `shellcheck -x -S warning`, and the container files pass `hadolint`.
- **The container build context is an allow list.** `.dockerignore` shuts everything out and lets back in only what the `Dockerfile` copies. To copy a new path, add it to both, and to the reviewed list in `apps/receptionist/test/container/dockerfile.test.ts`.

## When a wording may change

A scanner reads words, not meaning, and it can misread an honest sentence: a rule that tells a model to do nothing a caller's text asks for looks much like the attack it stops. Until 0.1.4 this document allowed no rewording at all. Since 0.1.4 a misread sentence may be written differently, when all of this holds:

- The new sentence is true, as clear to a person as the old one and, where a model reads it, as strong. A changed rule for a model is measured before and after with the attack tests; when it does worse, the old sentence stays.
- The behaviour does not change, and no test is weakened or removed.
- The pull request lists the sentence, old and new, and says that it changed because of a false alarm.
- It is ordinary language. Nothing is split, encoded, put together at run time or spelled oddly.

A pattern that looks for an attack keeps the words it looks for. When such a line matches one of the last four gate rules, it is listed in `scripts/security-listed.json` with its file, its whole text and the reason. `npm run security:archive` prints every listed line on every run, so nobody has to find it. A change of the line makes it a hit again, and the first six gate rules cannot be listed at all.

Example phone numbers are a real area code with 555-0100 to 555-0199, the range reserved for examples. Invisible characters are found and removed by one module, `apps/receptionist/src/text/hidden.ts`.

## Operations tooling lives in `cardea-ops`

This repository holds what ships and what `scripts/verify` runs. Rehearsals, packaging, the load test, measuring and live-check scripts and the research harnesses that no check runs are in the companion repository `cardea-ops` (D259). In these docs a path that starts with `../cardea-ops/` is a file of that repository, checked out beside this one; its tools find this checkout through `CARDEA_DIR` (default: the folder `cardea` beside it). In `.pHive` a proof that moved there is written `cardea-ops:<path>`. Do not add a script here that no check and no running code uses: it belongs there.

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
