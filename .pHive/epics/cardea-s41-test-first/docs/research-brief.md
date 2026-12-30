# What exists for testing a version before the real line gets it (PANT-4237)

Read in the code on 29 December 2026 (dev at `b5f97b063`). Paths below `apps/receptionist/src/` unless they start elsewhere.

| Piece | Where | What it gives |
|---|---|---|
| Where releases come from | `update/source.ts` | `github:` (the latest published release) or `folder:` (the highest version in a folder); two files per release, archive and signature |
| Who may release | `update/verify.ts`, `release-keys/*.pem`, `scripts/release-sign.mjs` | An Ed25519 signature over version and SHA-256 |
| Installing | `update/engine.ts` | Builds beside the running version, stops when quiet, copies the databases, migrates, checks health, puts everything back when a step fails |
| When | `update/services.ts`, `update/quiet.ts` | Hourly timer; never during a call or meeting; `update.failed` is not tried again |
| Several homes on one machine | `update/group.ts` | Homes that share a program folder are always updated together |
| Another program folder | `scripts/install` (`CARDEA_INSTALL_DIR`) | A second, separate program on the same machine |
| Sending to another machine | `update/send.ts` | Newest signed release of a folder here to a server's folder, checked on arrival; never replaces a newer one |
| Tests before a release | `scripts/verify`, `scripts/release-gate.mjs`, `docs/live-checks.yaml` | Everything that runs on the build computer, with stand-ins for the phone company |
| Calls Cardea places | `operator-call/`, ringing for put-through, `dispatch/calls.ts` | Three separate places that can dial |
| The device | `packaging/pi/first-boot`, `cardea-device.conf` (branch, not merged) | One image, one file of settings per device |

Missing: a role of an install; a record that a version passed on a running install; a feed that tells the two apart; a bar on whom a test
install may call; a runner for the checks.

## inconsistency_risk_signals

- One machine at first, but homes on one machine share a program folder and are updated together.
- "Test calls between our own numbers" and the phone company's limit of 2 legs at once for the whole account.
- A pass is worth what the test install has in common with the real one: data, settings, keys, device.
- The build computer also has the release key; the one who tests is the one who signs.
