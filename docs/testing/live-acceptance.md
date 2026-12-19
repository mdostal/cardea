# Scripted acceptance run (PANT-2788)

`scripts/live-acceptance` runs [the acceptance run](../first-receptionist.md#the-acceptance-run) as a script. It runs the same sequence in two modes.

## The sequence

1. **Setup.** The built `cardea init` sets up a scratch install from setup answers: Plivo with a number bought for the run, the screening criteria, a forward to the operator's phone and a quick-tunnel public address.
2. **Check.** `cardea doctor` reports no failure. `cardea settings show` lists the model and the number, and no key.
3. **Fit caller.** `cardea start` binds the number. A second number calls it and says the lines of the fit caller fixture (`fit-forward.convo.yaml`). A third number acts as the operator's phone. It answers, checks that it was rung with the caller's number, hears the whisper, presses 1 and speaks. The caller hears the operator. The call is recorded as `forwarded`.
4. **Non-fit caller.** The second number calls again with the no-fit lines (`no-fit-message.convo.yaml`). The operator's phone never rings. A message is taken, and `cardea messages list` shows it with a summary.
5. **Unanswered forward.** A fit caller calls again, and the operator's phone lets the forward ring out. On Plivo the call currently ends in silence and no message is taken ([PANT-3090](#known-gap)).
6. **Own server (S11.09).** A receptionist moves with `cardea where move` to a server over SSH. Cardea is installed and started there as a user service, and the operator listener answers on the server's loopback. The settings arrive, and the receptionist stays blocked until its secrets are typed in there. No secret of this install is anywhere on the server.

Every carrier callback goes through a recording proxy on its way to the install or the scripted phones. The proxy keeps the path, the form field names and the signature headers. The sanitiser turns each call into a carrier fixture. It replaces numbers with 555 placeholders and ids with zero ids, and it drops what was said.

## Fake mode

```sh
scripts/live-acceptance          # or: npm run acceptance:live
```

The run uses a fake Plivo network, a fake Deepgram and the stub model on loopback, reached through the [test provider pack](test-pack.md). Call audio is text framed in the media stream. The move goes to the fake SSH host of the S11.09 tests, and the harness's person at the terminal approves it. The run spends nothing and changes no check in `docs/live-checks.yaml`. `scripts/verify` runs it on every check. It takes about a minute, 25 seconds of which is the unanswered forward ringing out.

## Live mode

```sh
scripts/live-acceptance --spend [--from <home>] [--slug <slug>]
```

The same sequence runs against the real providers. It uses only what the setup wizard already holds:

- the Plivo account (Auth ID and auth token), the Deepgram key and the model of the wizard's receptionist on Plivo;
- `--from` names the wizard home; the default is `CARDEA_HOME`, else Cardea's default home.
- `--slug` names the receptionist when the home has several on Plivo.

A `--spend` run checks the wizard home before anything else. If it holds no Plivo account key, no Deepgram key, no model or no phone number, the run calls, buys and spends nothing. It exits with code 2 and lists each missing item with the `cardea settings wizard` command that gives it. It does the same when a public address cannot be had or when `podman` or `ssh` is not on PATH.

In a live run:

- **Numbers.** The run buys the install's number. The caller and the operator's phone are two more numbers of the same Plivo account: spare numbers with no application are used first, and any still missing are bought. Numbers bought for the run are released when it ends. `CARDEA_LIVE_KEEP_NUMBER=1` keeps them. `CARDEA_LIVE_NUMBER`, `CARDEA_LIVE_CALLER` and `CARDEA_LIVE_OPERATOR` name numbers of the account to use instead. `CARDEA_LIVE_AREA_CODE` sets where numbers are bought (default 415). The operator phone's number gets its own application back after the run.
- **Public address.** A `cloudflared` quick tunnel to the recording proxy. `CARDEA_LIVE_PUBLIC_URL` with `CARDEA_LIVE_PROXY_PORT` names an https address that already reaches a local port.
- **Own server.** A local Podman container (`scripts/live-acceptance-server/Containerfile`: Debian, sshd, a systemd user manager, Node 24) is the SSH host. The key pair, known hosts and SSH config live in the run's scratch directory, and an `ssh` wrapper in front of the real one adds `-F <config>`. Nothing is written to your home. The move is an approval-required operation (D41), so the run never approves it. It prints one command (`sh <scratch>/approve-move.sh`) for you to run and approve at a terminal, then waits up to 30 minutes for the server to answer (`CARDEA_LIVE_APPROVAL_WAIT_MS`). The container is removed when the run ends.
- **Results.** The carrier fixtures are written to `apps/receptionist/test/fixtures/plivo-live/`. Once they exist, `live-acceptance.test.ts` checks that the fake network sends no callback field the carrier did not. The results go into `docs/live-checks.yaml`:

| Check | Passed when |
|---|---|
| `plivo-callbacks` | the fit caller was whispered, put through and kept its caller ID |
| `s11-16-one-phone` | that, and the unanswered forward took a message |
| `s11-09-own-server` | the move to the container installed, started and answered, and no secret crossed |
| `first-receptionist-acceptance` | set to `failed` if the fit or non-fit caller failed. A pass leaves it for steps 7 and 8 of the hand-run list (stopping a recording, a restarted quick tunnel), which the script does not cover yet. |

Commit the ledger and the fixtures in one change, with the run's output in the pull request.

## Known gap

PANT-3090: on Plivo, a forward that is not taken hangs up in silence and takes no message. The fake run pins this (`run.ts`, the unanswered call), so the fix must change that assertion to `message_taken`. Until then, a live run records `s11-16-one-phone` as failed.

## Files

| File | What it is |
|---|---|
| `scripts/live-acceptance` | the entry point: modes, options, the refusal |
| `apps/receptionist/test/live-acceptance/run.ts` | the sequence |
| `network.ts`, `fake-plivo-net.ts`, `fake-deepgram.ts`, `text-audio.ts` | the fake and live phone networks |
| `phones.ts`, `proxy.ts`, `sanitise.ts` | the scripted phones, the recording proxy and the fixture sanitiser |
| `source.ts`, `keys.ts`, `ready.ts` | what a live run reads from the wizard and when it refuses |
| `server.ts`, `scripts/live-acceptance-server/Containerfile` | the container that plays the operator's server |
| `ledger.ts` | writes `docs/live-checks.yaml` |
| `live-acceptance.test.ts` | unit tests of the above, and the fixture contract |
