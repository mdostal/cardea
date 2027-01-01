# Research brief: cardea-s33-installed-app

Read on 28 December 2026 from `origin/dev` (`3455dd237`, after PR #717). Paths are relative to `apps/receptionist/src/` unless they start with `apps/`, `docs/`, `scripts/`, `packaging/` or `.pHive/`. Nothing was run and no call was placed. "Inferred" marks a conclusion the code does not settle by itself.

## The request (PANT-3735)
After the first good call on the real line (28 December), the operator found the call on the page by chance. They want:
1. to be told that something happened;
2. a phone number to put callers through to, set on the page;
3. the sound of the call to play back;
4. Cardea as an installed program with no port to see (PANT-3570 is that app);
5. the page not to mix calls typed in tests with real calls and messages.

## 1. Being told

| What | Where | State |
|---|---|---|
| Push kinds | `push/notify.ts:4-16`, `contracts/push.ts:228-238` | `approval`, `handover`, `booking`, `message`, `notes`, `cover`, `request`, `companion`, `missed`. |
| On a call's end | `push/notify.ts:89-103` | `booking` if it booked, `message` if a message was taken (unless a handover push went), otherwise `missed` if the caller reached nobody. **A call that ended any other way sends nothing.** |
| Default | `settings/schema.ts:962-963` | `pushKindOn` is `document.push?.[kind] ?? true`: every kind is on until switched off. |
| Who gets it | `push/notify.ts:76`, `push/service.ts:182-183` | Only browser sessions that subscribed and reach that receptionist; nothing at all without VAPID keys, which the first `ui.push.key` makes (`operations/ops/ui.ts:144-147`). |
| Subscribing | `apps/operator-ui/src/screens/Devices.tsx:51-88,126,130-131` | A "Turn push on" button on this browser's own card on Devices; each card says "Notifications on" or "No notifications". **Nothing anywhere else says that no device gets alerts.** |
| In the page | `apps/operator-ui/src/notify/CallAlerts.tsx` (mounted at `app/Shell.tsx:235`) | Call start: a banner, a tab-title prefix, a system notification when allowed, an optional tone (off by default, `notify/permission.ts:30-48`). Meetings too. **A call's end or a taken message shows nothing** (inferred from grep of `notify/`). |
| Secure context | `notify/permission.ts:15`, `notify/push.ts:8`, `docs/operator-ui.md:264-270` | `localhost` and `127.0.0.1` count as secure, so the computer Cardea runs on can take notifications; a plain-http LAN address gets only the banner. |
| Channel notices | `channels/notices.ts:1-18`, `adapters/channel/chat-sdk/index.ts:297-299`, `docs/channels.md:192-212` | One notice per taken message or call needing attention, to every running operator-only channel whose adapter has `notify`: Slack, Telegram, Discord. Gmail and IMAP have no `notify` (inferred). Caller text only with `notices.include_summary`, off and protected. |
| Service worker | `apps/operator-ui/public/notify-sw.js:13,35-72` | Handles `push` (a fixed title per kind) and `notificationclick` (opens the screen and id). |

## 2. Putting callers through

| What | Where | State |
|---|---|---|
| Target | `screening/config.ts:31,39-43,86-98,201-212` | `{id, label, e164}`, at most three, ids unique, label without a number, number checked by libphonenumber. |
| Stored | `settings/screening-source.ts:37-45,69-75` | `response_rules.screening.forwardTargets`. Any change throws `ConfirmationRequiredError` unless confirmed: a typed confirmation, **not** a D41 approval (`settings/protected.ts` has no forward key). |
| Set by | `wizard/steps/screening.ts:22-27,50-51,164-187` | Only the setup wizard's `forward_target` step: one target, id `operator`, label "the owner". |
| Changed later | `wizard/apply.ts:1110-1115`, `cli/commands/settings.ts:72-74` | No later path found (inferred): `settings.wizard` and `settings.rules.set` do not reach it. |
| On the page | `apps/operator-ui/src/screens/*` | Nothing shows or edits a target. `live/TakeoverBar.tsx:125-181` shows the first target's label and a Put through button; `screens/YourRules.tsx:822-835` edits only `handover.ring`. |
| At run time | `screening/gate.ts:59`, `takeover/service.ts:466-500`, `adapters/channel/phone-plivo/adapter.ts:419-445,483-560` | The model proposes `{forward, targetId}`; code checks the id. The operator can press Put through (`calls.live.forward`, not on MCP: `control/exclusions.ts:156-162`). Plivo dials for 25 s with a whisper and `confirmKey="1"`; it counts only when 1 was pressed, otherwise the caller leaves a message (s29-put-through, done). |
| Checked before use | none | No test ring. Trial carrier accounts ring only verified numbers (`docs/phone.md:353`). |
| The operator's own number | `operator-call/number.ts:7-24`, `control/ui/operator-phone-route.ts` | D141 (LOCKED): one number confirmed by a call that a signed-in person asked for. It is not a forward target today. |

## 3. Playing the call

| What | Where | State |
|---|---|---|
| Player | `apps/operator-ui/src/records/Playback.tsx:1-80`, `screens/CallDetail.tsx:29,167,175` | Fetches the audio with the token into a blob URL; each timed line jumps to `at_ms - audio_lead_ms`. |
| Route | `http/recording-playback.ts:21`, `recording/playback.ts` | `GET /api/v1/calls/:slug/:id/recording`, operator listener, `read_sensitive`. Streams from the carrier recorder's `fetch`; writes nothing to disk. Answers `no_audio` or `no_player`. |
| Who records | `recording/paths.ts:31`, `recording/host.ts:104-117` | Audio needs: default on, the runtime reports audio, a recorder wired, and the channel in `AUDIO_CAPABLE_CHANNELS`, which is only `channel.phone-twilio`. Otherwise `transcript_only`. |
| The recorder contract | `recording/host.ts:66-80` | `CallRecorder { start, stop, delete?, fetch? }`, carrier-shaped. |
| Plivo | `docs/phone.md:86` ("This path keeps transcripts only"); no recorder in `adapters/channel/phone-plivo/` | Confirmed: a Plivo call with recording on keeps a transcript only, because the path has no recorder, so the mode is `transcript_only` and no announcement is made. |
| A guard to know about | `adapters/channel/phone-plivo/adapter.ts:627`, `phone-sinch/adapter.ts:217` | `if (await desk.wiring.recordingAnnouncement?.()) return missed(desk);` A Plivo or Sinch call is **refused** if the mode ever becomes `audio`. Wiring a recorder without changing this line turns every call into a missed one. |
| The sound on the socket | `adapters/channel/phone-plivo/adapter.ts:352`, `phone-plivo/media.ts:123,282-294` | Bidirectional stream, mu-law 8 kHz. Caller audio arrives as `inbound` media frames; Cardea's own voice (with room sound) leaves through `playAudio`. Both legs pass through Cardea (inferred: enough to record both). Timing of the outgoing bursts is the hard part (`media.ts:287`). |
| Local files | `data-handling/recordings.ts:2-10` | Already looks for `<receptionist dir>/recordings/<id>[.<ext>]`; nothing writes one. Erase and retention know this path. |
| Audio helpers | `room-sound/pcm.ts:8-33,49,84,123`, `speech/telephone-audio.ts:6,21,95,128,141` | mu-law, resample, `readWav`, `writeWav` (mono). No stereo writer. |
| Decisions | D26, D41, D42, D47, D51; D130 (PROPOSED, s25) | D130 (1) would fetch the carrier's audio into a local package and changes `docs/recording.md`'s "no audio is stored by Cardea". s25 is planned, not built, not reviewed by the operator. |

## 4. Test talks among real calls

| What | Where | State |
|---|---|---|
| Call record | `store/migrations/receptionist/0004_calls_messages.sql:9-25`, `calls/sqlite-store.ts:49-85` | No practice, test or demo column. |
| Practice | `core/stored-talk.ts:76,91`, `core/stored-try.ts:31,65,73`, `core/talk-google.ts:223`, `channels/host.ts:418,482,685` | `practice: true` reaches the host and changes only knowledge answering; it is never stored. |
| What tells them apart | `calls/records.ts:104-113`, `operations/ops/calls.ts:45,79` | `callPathOf`: `phone`, `meeting`, `terminal`, `browser_voice`, or `null` for typed. Derived from `channel_id`; the Talk page is `channel.local`, the try page `channel.try`. |
| Screens | `screens/Calls.tsx:158-217`, `Home.tsx:133,154`, `Messages.tsx:49-50,202` | Filters by outcome, time and text; Home counts every call; Messages sorts by read. The UI labels test talks ("Test talk", `records/plain.ts:8-24`) but never hides them. |
| Messages from tests | `calls/sqlite-store.ts:309` | `insertMessage` does not check the channel (inferred: a message taken in a typed talk is a message like any other). |
| Setup interviews | `0052_intake_interviews.sql:5`, `screens/Interviews.tsx` | Already separate. |
| Demo | `apps/operator-ui/src/demo/*` | An in-page client with no server (PANT-3399, PANT-3734); never in a real install (inferred). |

## 5. The installed app (PANT-3570)

| What | Where | State |
|---|---|---|
| Web app | `apps/operator-ui/public/manifest.webmanifest`, `index.html:11`, `screens/InstallHint.tsx` | `display: standalone`, scope `/ui/`, icons; Chrome and Edge offer install. The manifest link is at the root while its scope is `/ui/` (inferred: worth checking). |
| Service | `cli/commands/where.ts:90-95`, `where/service.ts` | Linux: systemd user unit or Podman Quadlet. macOS: launchd agent from `scripts/install` (`local.cardea`). Windows: s32 (scheduled task planned). |
| Mac package | `cardea-ops:packaging/mac/` | "Install Cardea.app" runs the installer; it does not open Cardea afterwards as an app. |
| Address | `core/listen-config.ts:5-18`, `where/new-home.ts:137` | Operator listener `127.0.0.1:8752`; a second home gets its own port. |
| Sign-in | D133 (LOCKED), D135, `control/ui/this-computer.ts:1-15` | A browser on the same computer and account opens signed in; it requires a loopback peer and host name. A reverse proxy or a local name other than loopback would lose that (inferred from the checks). |
| Launcher | none | No `.desktop` file, Start-menu shortcut or icon install anywhere. |
| Hold | PANT-3570 `blocked_reason` | "backlog by the operator's word (26 Dec): starts after the install walk and the first release". `v0.1.0` is tagged. PANT-3735 (28 Dec) asks for it again. |

## 6. What else touches this
- **s25 library** (planned): recordings become files, the Library screen. This epic records the sound of calls Cardea already carries; s25 later packages and copies those files.
- **s30** (in progress): the confirmed operator number (D141) and the call to the operator.
- **Level zero rule** (operator): no test, gate or script opens a window on the operator's desktop. The installed-app story must be tested without launching a browser window.
