# Clean-machine install rehearsal (PANT-2697)

Date: 2026-12-16
Story: `s11-install-rehearsal` (`.pHive/epics/cardea-s11-install-and-launch/stories/s11-install-rehearsal.yaml`)

## Environment

Clean isolated user environment (`env -i` with fresh `HOME`, `XDG_DATA_HOME`, minimal `PATH` containing only Node 24.18.1, `git`, and `/usr/bin:/bin`, and a fresh clone of `HEAD` outside any existing home).

`scripts/install-rehearsal` runs in a clean `node:24-slim` container user when `docker` or `podman` is available, and falls back to the isolated local user mode above when no container engine is present.

## Snags found and fixed

| # | Snag | Root cause | Fix | Proof |
| --- | --- | --- | --- | --- |
| 1 | `cardea --version` failed with `error: unknown option '--version'` | `apps/receptionist/src/cli/program.ts` registered only the `version` subcommand, not Commander's `-V, --version` option. | Added `.version(version, '-V, --version', 'Print the Cardea version.')` and `configureOutput` in `apps/receptionist/src/cli/program.ts`. | `apps/receptionist/test/e2e/install-rehearsal.test.ts` + `scripts/install-rehearsal` |
| 2 | `cardea setup --answers answers.example.yaml` failed with `error: unknown command 'setup' (Did you mean status?)` | The README refers to "the setup wizard", and newcomers try `cardea setup`, but only `cardea init` existed. | Added `.alias('setup')` to the `init` command in `apps/receptionist/src/cli/commands/init.ts`. | `apps/receptionist/test/e2e/install-rehearsal.test.ts` + `scripts/install-rehearsal` |
| 3 | No single short install path at the top of `README.md` | Newcomers had to scroll past 80+ lines of vision/Pantheon context and piece together `Quickstart`, `First run`, and `Talk to a receptionist`. | Added `## Install in five minutes` near the top of `README.md` with the exact copy-pasteable commands from install to first console conversation, kept in lockstep with `scripts/install-rehearsal` via `checkInstallRehearsalSync` in `scripts/docs-check.mjs`. | `npm run docs-check` + `apps/receptionist/test/e2e/install-rehearsal.test.ts` |
| 4 | `npm ci` took 84s on a clean clone | Running `npm ci` without `--ignore-scripts` executed lifecycle scripts unnecessarily; `scripts/verify` already uses `npm ci --ignore-scripts`. | Updated the "Install in five minutes" block and `scripts/install-rehearsal` to use `npm ci --ignore-scripts && npm run build`. | Before/after timings below |

## Before and after timings

| Step | Before | After | Notes |
| --- | --- | --- | --- |
| `git clone` | 1s | 0s | Local clone of `HEAD` |
| `npm ci` + `npm run build` | 90s (84s + 6s) | 52s | `npm ci --ignore-scripts && npm run build` |
| `cardea --version` | FAILED (`unknown option`) | 1s | Prints `0.1.0-dev.0` |
| `cardea setup --answers answers.example.yaml` | FAILED (`unknown command`) | 2s | Creates `example-studio` receptionist, `problems: none` |
| `cardea doctor` | 2s | 1s | All checks `ok` (2 informational `note`s) |
| `cardea talk example-studio --script ...` | 1s | 2s | Scripted console conversation replies and records outcome |
| **Total** | **failed** | **58s** | Full clean-user rehearsal under 1 minute |
