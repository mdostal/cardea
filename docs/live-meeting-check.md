# Live meeting check

`cardea check live meeting <slug>` proves, against a real Google Meet meeting, that a receptionist joins a
meeting it booked, says its opening line, hears what it is asked and answers out loud in time. It is the only
evidence a release may use to claim meetings work (`meeting-live-check` in `docs/live-checks.yaml`); tests with
fixtures never count.

It books a real meeting and drives signed-in browser profiles, so it runs at a terminal only. It is listed in
`apps/receptionist/src/operations/exclusions.ts` (D27) and has no API or MCP form.

## Before you run it

- A Cardea checkout, built (`npm run build`): the check is `scripts/live/meet-e2e.mjs`, and the command looks
  for it above the build it runs from.
- A receptionist with a meeting seat set up (`cardea meetings joiners add <slug> channel.meet-browser`),
  `booking.google` as its booking adapter (it adds the Meet link), and a Gemini Live voice runtime. `cardea doctor <slug> --meetings` must pass.
- A tester profile: a scope directory whose `chrome` profile is signed in to Google. By default it is the
  receptionist's own account in a second profile, so the tester joins by link with no knock. Another account
  works when its owner agreed to take part. Anonymous guests are not used; guest admission is checked in
  PANT-3225.
- Linux with a separate display (gamescope or Xvfb). Nothing opens on your screen.

## Running it

```sh
cardea check live meeting <slug> --attendee <the receptionist's own address> --tester-profile <dir>
```

| Flag | What it does |
| --- | --- |
| `--attendee <email>` | The one invited account. Use the receptionist's own, so nobody outside is invited. |
| `--tester-profile <dir>` | The scope directory of the signed-in tester profile (`<dir>/chrome`). |
| `--no-record` | Print the result without writing it to `docs/live-checks.yaml`. |
| `--home <path>` | The instance home (default `CARDEA_HOME`, then the XDG data directory, or `%LOCALAPPDATA%\Cardea` on Windows). |

What it does, in order:

1. Runs `cardea doctor <slug> --meetings` and stops on any failure.
2. Uses the running service, or starts one and stops it at the end.
3. Checks the receptionist's Google profile. On a sign-in challenge it stops and names it
   (`challenge:code`, `challenge:phone`, `challenge:captcha`, `challenge:verify`).
4. Asks once, at the terminal, to book a 15-minute meeting starting about three minutes from now. Nothing is
   booked without a yes.
5. Books it with `booking.create`, approving the held request with `booking.approve` when the receptionist
   holds requests.
6. Joins the tester by link from its own separate display, so the opening line has someone to reach.
7. Lets the receptionist join the booked meeting by itself (PANT-3220); `meetings.sync` only reads the
   calendar now instead of in a few minutes.
8. Plays three recorded questions (`scripts/live/questions/`, synthetic speech) through the tester's
   microphone, one turn at a time, and waits for each reply to end.

On every exit, a failure or Ctrl-C included, it leaves the meeting, closes the tester and its display, cancels
the booking and stops a service it started.

## What passes

Level 1 passes only when all of these hold:

- the receptionist was in the meeting within 60 s of the start;
- the tester received sound after joining, and the event stream has `reply.spoken` for the opening line
  (turn 0);
- for each of the three questions: a `turn.heard` that matches the question, a `reply.spoken` for that turn,
  and reply sound at the tester within 3 s of the end of the question, measured from the end of the question
  to the first sound above silence the tester received;
- the voice runtime's gate as configured (`strict` by default). The time is that of the first audio the gate
  let through to the other side of the call, never the model's first frame.

A join, a greeting, a model frame or a reply the tester never heard does not pass.

When the tester received no sound at all, the run is **inconclusive**: the call carried no audio, which says
nothing about the receptionist. Retry with a distinct participant who agreed to take part.

Level 2 (three speakers, ten turns) is recorded on its own as `meeting-live-check-l2` and is not needed for a
release.

## The ledger

Unless `--no-record` is given, the result goes into `meeting-live-check` in `docs/live-checks.yaml`: status,
date, the commit it ran on, and `measurements` with the time, gate, join time, the aggregate receive energy at
the tester, the opening line and, per question, `heard`, `reply_spoken`, `first_audio_ms` and `receive_rms`.
Only aggregate energy and timings are kept: no audio, transcript or address. `scripts/live-checks.mjs` refuses a
result that does not hold together, such as a pass with a late reply.

`scripts/release-gate.mjs` supports a release's meeting claim only with a level 1 pass from the last 7 days on a
commit in the release's history. Otherwise it labels the claim "not proven live" and says why; a release that
claims nothing about meetings is not held back.

## The seats

The receptionist's seat must carry no automation, test or debugging switch (D96, PANT-3236). On Linux the check
reads the command line of the Chrome on the receptionist's profile and stops when it finds one. The receptionist
side of the call is not instrumented, so its `turn.heard` events are what show it heard.

The tester's seat is test equipment, not a receptionist: it is driven over a loopback debugging port so its
microphone and received sound can be measured, and it never runs on the receptionist's profile.
