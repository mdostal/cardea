# Live acceptance

Two scripts prove the phone path and the move to your own server end to end, with the built `cardea` program. Both run in `scripts/verify` without spending anything. The phone script can also run against the real carrier, speech service and model, using only the keys the setup wizard holds.

## The phone path: `scripts/live-acceptance`

The script sets up a scratch install with a phone number, then places two calls to it from a scripted phone:

- **fit caller**: speaks the lines of a caller who fits. The install forwards the call. A second scripted phone, acting as the operator's phone, answers, checks the caller ID it was rung with and the whisper, presses 1 and speaks, and the caller hears it. The call is recorded as forwarded.
- **non-fit caller**: speaks the lines of a caller who does not fit. The install takes a message and never rings the operator.

Every carrier callback passes through a recording proxy. The run sanitises the recordings: numbers become 555 numbers, ids become zeros, and speech and account ids are dropped.

| Mode | Command | What it uses |
|---|---|---|
| fake (default) | `scripts/live-acceptance` | A fake Plivo network and a fake Deepgram on loopback, reached through the [test provider pack](test-pack.md). A stub model answers with the fixtures' decisions. Spends nothing. `scripts/verify` runs this as the required step `live-acceptance`. |
| live | `scripts/live-acceptance --spend` | The real Plivo, Deepgram and model. Places real calls and may buy a number. Writes the sanitised recordings to `apps/receptionist/test/fixtures/plivo-live/` and the results to `docs/live-checks.yaml` (`live-acceptance`, `plivo-callbacks`). |

A live run takes its keys from a wizard home, never from anywhere else:

| Variable | Meaning |
|---|---|
| `CARDEA_LIVE_KEYS_FROM` | the wizard home whose `secrets.env` holds the Plivo, Deepgram and model keys |
| `CARDEA_LIVE_ANSWERS` | an answers file with the model's settings that are not secret (`adapters.llm`, its base URL and model) |
| `CARDEA_LIVE_CALLER` | a number on the same Plivo account that places the calls |
| `CARDEA_LIVE_OPERATOR` | a number on the same account that acts as the operator's phone; its application link is restored after the run |
| `CARDEA_LIVE_NUMBER` | optional: use this number for the install instead of buying one |
| `CARDEA_LIVE_KEEP_NUMBER=1` | optional: keep a number bought for the run (by default it is released) |
| `CARDEA_LIVE_PUBLIC_URL`, `CARDEA_LIVE_PROXY_PORT` | optional: an https address that reaches that loopback port; without them a cloudflared quick tunnel is started |

`scripts/live-acceptance --help` prints the same list. Opting in with `--spend` is the only human step.

## Contract fixtures

`apps/receptionist/test/live-acceptance/contract.test.ts` is part of the default test suite. For every kind of callback the live run recorded (answer, redirect, confirm, dial action, hangup), each field the fake Plivo sends must appear on the same kind of callback from the real carrier. A recording may hold only 555 numbers and no speech. Until a live run has been recorded, the test checks that the ledger does not mark the Plivo callbacks as checked.

## Your own server: `scripts/own-server-check`

The script starts a container to act as the SSH host. The container is Debian with Node 24, npm, an SSH server and a systemd user manager for its user `cardea`, built from `apps/receptionist/test/live-acceptance/own-server/Containerfile`. Then:

1. `cardea init --answers` sets up a scratch install that picks "your own server". Its hosted model has a sentinel key. The move waits for approval.
2. The approval is given the way a person at the terminal gives it. `cardea where move` then runs over this machine's `ssh` and `git archive`, without the test pack.
3. The check passes when:
   - the move reports the server answering, with the operator listener at `http://127.0.0.1:8752 on cardea-own-server`;
   - Cardea runs as a systemd user service;
   - `cardea receptionist list` on the server shows the receptionist blocked until its key is entered there;
   - neither the model key nor the install's operator token appears in any file under the server user's home.

The SSH key, `known_hosts` and SSH config are created in the run's scratch directory. A wrapper placed first on `PATH` points `ssh` at that config, so your own SSH setup is never read or changed. The container is removed at the end, and the image is kept as a cache.

It needs docker (run privileged) or podman. Set `CARDEA_CONTAINER_ENGINE` to choose one. When no engine answers, the script skips: `scripts/verify` reports `own-server` as SKIP, which is optional unless `CARDEA_REQUIRE_CONTAINER=1`. `scripts/own-server-check --record` also writes the result to `docs/live-checks.yaml` (`s11-09-own-server`).
