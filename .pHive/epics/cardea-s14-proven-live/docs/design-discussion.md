# S14 Proven live: design discussion

> Sections 4 and 6 record the original proposal and risks. For implementation use the story files and
> the resolutions in §8, including human sign-in, a signed-in tester and the release claim rule.


Epic ticket: PANT-3217. Status: planned on 20 Dec 2026, after a failed live test call.

## 1. Goal

An operator sets up a receptionist, gives it its Google account, and books a meeting with it. At the booked time the receptionist joins the meeting on its own, says its opening line, hears what people say and answers them. All of this runs on the operator's own machine with nothing appearing on the operator's screen. The same path then runs on a rented server.

"Done" means two things:

- A scripted live check against real Google Meet passes and is recorded in the live-check ledger.
- The release gate refuses a release without a recent pass.

Everything a live check covers also has a local test that runs in `scripts/verify` without a visible window.

## 2. What happened on 20 Dec

The receptionist booked a Google Meet on its own calendar and never joined it. When it was forced into the call by hand, it played one recorded line and heard nothing. Research on dev 891dcf08 found six causes:

| # | Cause | Where |
|---|---|---|
| 1 | The meetings sync reads `calendar.google`'s calendar (default `primary`), but `booking.google` writes to a secondary calendar. Nothing links the two. The default filter `meetings.select=attendee` with no `invite_address` keeps no events. | `calendar/select.ts:28-40`, `settings/schema.ts:830`, `booking/google/settings.ts:32` |
| 2 | Chrome is spawned with no DISPLAY and there is no hidden display. Without a display the join fails as `provider_error`; with the operator's display it would take over their screen. | `meet-browser/attach.ts:182` |
| 3 | Nothing checks that the joiner profile is signed in before a join, and no operation signs it in. | `meet-browser/chrome.ts:25` |
| 4 | Hearing is captions only, found by minified class names, and fails silently when they change. Remote-audio hearing exists only in unmerged PR #229. | `meet-browser/meet-page.ts:509-517` |
| 5 | Meeting settings, adding a joiner and `booking.create_mode` are terminal-prompt only, one setting at a time. There is no scripted end-to-end setup. | `settings/protected.ts:40-71`, `operations/ops/meetings.ts:305` |
| 6 | No test runs against a real Meet. The only real-Chrome test needs `CARDEA_DESKTOP_TESTS=1` and a visible window. The meeting live check is `not_run`. | `test/adapters/meet-browser-attach-chrome.test.ts:36`, `docs/live-checks.yaml:80` |

## 3. What scratch probes proved on dragon (not product code)

- `gamescope --backend headless -W 1280 -H 800 -- <cmd>` runs `<cmd>` with a private X display (`DISPLAY=:3`). It needs no sudo, shows no window and leaves the operator's input alone.
- Google Chrome 159 on that display signed in to the receptionist's Google account by email and password. There was no second-step challenge, and the profile kept the login across restarts.
- From that profile Chrome joined the booked Meet as the account. An init-script wrapper around `RTCPeerConnection` saw every remote audio track (3 live).
- A cookie session copied from the secret store did not sign in: Google listed the account as "Signed out". A real login is required, and a copied session is not a path.
- Gemini Live accepted a one-use token minted server-side with the receptionist's Gemini key and started a session. The key never reached the page.

## 4. Approach

### 4.1 Hidden seat (S14-01)

The joiner gets a **seat**: a display plus a kept Chrome profile. A display is chosen through a small adapter list, in this order:

1. `gamescope-headless`;
2. `xvfb` (`Xvfb :N`);
3. `existing` (a DISPLAY already given to the service, as on a server image);
4. `desktop`, a visible window on the operator's own screen. The operator must switch this on; it is never a fallback.

The service starts the display once and reuses it for every join. The doctor names the first adapter that works and, when none does, says exactly what to install. There is no silent fallback to the operator's screen.

Tests: unit tests for adapter choice and environment. A **hidden real-Chrome** test that runs in `scripts/verify` when gamescope or Xvfb is present and is skipped with a printed reason otherwise. This replaces the `CARDEA_DESKTOP_TESTS` gate for every test that no longer needs the visible desktop.

### 4.2 Joiner sign-in as an operation (S14-02)

`meetings.joiners.sign_in <slug>`:

1. opens the seat's Chrome on Google's sign-in page;
2. fills the account address and the password from the receptionist's secret store, entered once through the wizard at a terminal (D41);
3. confirms the result on `myaccount.google.com`.

When Google shows a second step (code, prompt on a phone, captcha), the operation:

- stops;
- reports the kind of step;
- puts a screenshot in the operator live view;
- waits for the operator to finish it there, or to run `cardea meetings joiners sign-in --by-hand` (forwarding of clicks and keys from the live view is S14-02b, out of scope here).

`meetings.joiners.status` reports, per joiner: `signed_in`, `signed_out`, `challenge` or `unknown`, and when it was last checked. A join first checks the status and refuses early with `sign_in_required`; it never knocks as a guest by mistake.

### 4.3 Booked means joined (S14-03)

An event that `booking.google` creates is always a meeting the receptionist attends:

- The booking write adds an extended private property `cardea_booking=<booking id>` and adds the receptionist's own address as an attendee.
- The meetings sync reads every calendar the receptionist owns: the `calendar.google` calendar plus the booking calendar.
- `selectInvitations` always keeps events that carry `cardea_booking` for this receptionist, whatever `select` says.
- The wizard sets `invite_address` to the account address when the calendar is the receptionist's own, so the default no longer drops everything.

### 4.4 Hear and answer through the voice runtime (S14-04)

- Land PR #229 (PANT-2684). It taps remote audio, with captions as the fallback.
- Add a meeting path for `voice_runtime.gemini_live`. Tapped PCM goes over a page binding to the runtime in Node, which holds the key; the page never sees a key or a token. The runtime's audio comes back through the existing `cardeaVoice` fake microphone. Barge-in stops playback.
- The fixed rules (D38) are the system instruction, and the runtime's `gate` setting is respected (`strict` by default).
- Every heard and said line goes into the meeting event stream (D46) and the transcript.
- A hearing health event fires when 20 seconds of meeting pass with remote audio present and no utterance (links PANT-2804). It also fires when captions are on screen but zero rows are read.

### 4.5 One scripted setup that still asks a person once (S14-05)

`cardea setup apply <answers.yaml>`:

1. validates the whole file;
2. prints one summary of every protected change, covering calendar, meetings, joiner, `booking.create_mode` and secrets by name only;
3. asks once at the terminal.

This keeps D41: approval-required changes still need a person at a terminal, but one confirmation covers the file. Over the API or MCP it creates one pending approval for the whole file. It also fixes two wizard defects found on 20 Dec:

- the calendar wizard stops with "`invite_address` has no answer" and then refuses the same key as "not a question of this wizard";
- text fields are pre-filled with a default (`primary`), so typed text is appended to it instead of replacing it.

### 4.6 Doctor preflight (S14-06)

`cardea doctor <slug> --meetings` checks the following, each with a "how to fix" line:

- Chrome is installed (and offers to fetch it into the install, no sudo);
- a seat display works;
- the joiner is signed in;
- the Google Calendar API is enabled for the client's project (a real API call, giving the exact enable link on a 403);
- the OAuth client type can use the redirect the wizard will use;
- the booking calendar is one the meetings sync reads;
- the voice runtime has a working key.

### 4.7 Live check against real Meet (S14-07)

`scripts/live/meet-e2e.mjs`, also `cardea check live meeting <slug>`:

1. books a meeting through the receptionist's booking operation, five minutes ahead, with a tester attendee;
2. starts the service, or uses the running one;
3. a **tester** seat joins the same Meet as an anonymous guest, on a second hidden display with its own Chrome. The receptionist admits it, as the host of its own meeting;
4. the tester's microphone plays a recorded question;
5. the tester taps the receptionist's audio.

Assertions:

- the receptionist joined within 60 seconds of the start;
- its opening line was heard by the tester (non-silent audio, plus the event stream's `said` event with the opening line);
- the receptionist's event stream shows a `heard` utterance whose text matches the question;
- a reply started within 3 seconds of the end of the question;
- the tester heard non-silent reply audio.

The result goes into `docs/live-checks.yaml` (`meeting-live-check`), with time, commit and measured latencies. The release gate (PANT-2704) requires a pass on the release commit's parent chain within 7 days.

### 4.8 Real Meet page fixtures (S14-08 = PANT-2802)

The tester seat records real Meet DOM snapshots: pre-join, in-call with captions on, the knock and admit dialog, and leave. They are stored as fixtures with identifying text scrubbed. The caption reader, join steps and admit steps run against them in `scripts/verify`. When Google changes the page, a re-record makes the failing test show which selector broke.

## 5. Dependencies and order

```mermaid
graph LR
  accTitle: S14 story order
  accDescr: Booking and sign-in feed doctor. Doctor, booking, hearing and setup feed the live check.
  s14-01-hidden-seat --> s14-02-joiner-sign-in
  s14-02-joiner-sign-in --> s14-06-doctor-preflight
  s14-03-booked-means-joined --> s14-06-doctor-preflight
  s14-01-hidden-seat --> s14-09-host-admits
  s14-01-hidden-seat --> s14-02b-remote-sign-in-view
  s14-02-joiner-sign-in --> s14-04-hear-and-answer
  s14-01-hidden-seat --> s14-08-meet-page-fixtures
  s14-03-booked-means-joined --> s14-07-live-check
  s14-04-hear-and-answer --> s14-07-live-check
  s14-05-scripted-setup --> s14-07-live-check
  s14-06-doctor-preflight --> s14-07-live-check
```

PR #229 (PANT-2684) is a prerequisite of S14-04 and goes to review first.

## 6. Risks

- **Google flags automated sign-in.** Sign in once and keep the profile; never sign in again unless the status is `signed_out`. Detect a challenge and hand it to the operator; never retry in a loop.
- **Meet changes its page.** The S14-08 fixtures plus the hearing health event turn silent breakage into a named failure.
- **Gamescope is missing on other machines.** Xvfb and `existing` cover servers, and the doctor names the install step.
- **One Gemini Live stream hears the mixed audio of everyone.** Speaker names then come from the active-speaker DOM, as in PR #229, and are attached to utterances as data.

## 7. Open questions, each with a default

1. Where the receptionist's Google password lives. Default: the install's own secret store, entered once in the wizard at a terminal. In Pantheon mode it comes from Portunus.
2. Whether the live check can run unattended (nightly). Default: no. It runs before each release and on demand, because it uses the real Google account.
3. Whether a visible window is ever the default on a desktop without gamescope or Xvfb. Default: no. The doctor says what to install, and the operator can switch on `seat.display=desktop`.

## 8. Grill round 1: resolutions (27 findings, grill-record.md)

New evidence gathered while resolving them (20 Dec, scratch probes on dragon):

- An **anonymous guest** from an ordinary Chrome Stable on the hidden display, steered over a loopback DevTools port, was turned away with "You can't join this video call". `navigator.webdriver` was true. This matches 15 Dec.
- A **signed-in account** in Chrome on the hidden display joined the same meeting and saw every remote audio track. Google's bot check spares signed-in accounts, not controlled anonymous browsers.

### Operator decisions (each with a default; the build proceeds on the default)

**OD1: Hidden display for Meet.** This amends the 15 Dec direction "no headless or virtual display" (`attach.ts:1-11`, `docs/meetings.md:298-308`).
- The 15 Dec failures were anonymous or test-build browsers. The 20 Dec probe was a signed-in account on Chrome Stable, and it joined.
- The operator asked on 20 Dec for nothing on screen and for a path that deploys to a server.
- **Default:** a hidden display (gamescope headless, else Xvfb) running ordinary Chrome Stable in attach mode, with no automation switches. Every other attach-mode rule stays.

**OD2: Who signs the joiner in.** The rule "Cardea never types a Google password" stays.
- **Default:** sign-in is a person's action. The operator runs `cardea meetings joiners sign-in <slug>`, which opens that Chrome visibly on their own screen because they asked, or in the operator UI's remote view on a server (S14-02b). The signed-in profile is then reused on the hidden display.
- **Alternative (needs a new D-number):** Cardea types the password from the install secret store, with a terminal approval for each sign-in (the D78 pattern).
- For the 20 Dec test install, the operator's agent signed the profile in outside Cardea, with the Portunus password tagged for agent tooling. Cardea's code never saw it.

**OD3: The live check's tester.** Anonymous guests are refused, so the tester must be a signed-in Google account.
- **Default:** the tester is the receptionist's own account in a second profile (Meet allows one account on two devices), joining by link with no knock.
- **Fallback:** the operator names a second account they already have. No new provider account is asked for (D45).

**OD4: Release gate.** The honest-notes rule stays.
- **Default:** no hard block for every release. A release whose notes claim "joins and answers meetings" needs a `meeting-live-check` pass within 7 days. Without one, the claim is printed as "not proven live" (`scripts/release-gate.mjs`, PANT-2782).

### Resolutions by finding

- **V1. Seat.** Drop the noun. The meet-browser joiner gets a `display` capability (C4). There is one hidden display per Cardea service, shared by each receptionist's profile. The tester in S14-07 starts its own.
- **V2. Addresses.** The attendee and `invite_address` are the receptionist's **plus address** under D69 (for example `concierge+<slug>@`), never the bare account. Two receptionists on one account therefore never both select one meeting (T4).
- **V3. Event names.** Use the existing `turn.heard` and `reply.spoken`. Hearing health extends #229's `meeting.state.data.audio.fallback` with `no_utterance` (S14-04) rather than adding a new event type.
- **V4. Gate and ledger.** The gate is `scripts/release-gate.mjs` (PANT-2782). S14-07 adds `commit` and `measurements` fields to the ledger schema validated by `scripts/live-checks.mjs`.
- **V5. Token.** The page-side token was a probe only. The design is Node-side Gemini Live over a page binding; the page holds no key and no token.
- **H1, T5. Server sign-in and challenges.** A sign-in challenge is finished by a person in a visible window they opened (OD2). The remote sign-in view for servers is S14-02b, a new ticket. Screenshots of account pages never go into stored events.
- **H2.** Resolved by OD3.
- **H3. Admitting.** New story **S14-09 host admits expected guests**:
  - a confirmed operation;
  - it admits only knocks whose display name equals a one-time name set for the booking, or the booking's own attendee name;
  - display names are untrusted text;
  - anything else is left waiting and reported.
  - With the OD3 default the tester needs no admitting, so S14-09 does not block S14-07.
- **H4, P3. Desktop leaks.**
  - Chrome on the hidden display gets an allowlisted environment: no WAYLAND_DISPLAY, XAUTHORITY, DBUS, PULSE or PIPEWIRE variables, and a private XDG_RUNTIME_DIR.
  - Switches: `--mute-audio`, `--password-store=basic`, `--disable-notifications`.
  - The boundary test asserts this. The hidden real-Chrome test runs in `scripts/verify` only after that boundary test passes, with one worker.
- **H5. Servers.** The display order depends on the host: gamescope first only where a Vulkan device exists, otherwise Xvfb. The doctor proves a display by starting Chrome on it, not by finding the binary.
- **H6. Fetching Chrome.** `cardea setup chrome` (a confirmed operation, not part of doctor) extracts the official Chrome **Stable** package into the install, as done on 20 Dec. It is never Chrome for Testing. `doctor` stays read-only and only reports.
- **H7. The check's booking.** The check runs at a terminal. It asks once to approve its own test booking through `booking.approve`, the normal operation, with no bypass. The tester joins by link (OD3), so no tester address is needed.
- **T1, P4. Hearing contract.** S14-04 defines a runtime-neutral meeting-hearing contract. #229's LiveKit and OpenAI recognizer and the new Gemini Live path both plug into it.
  - The receiver tap and the `cardeaFrame` binding come from #229.
  - Nothing is forwarded before admission and the opening disclosure.
  - The wizard says which provider hears participants (D64).
  - If #229 hard-wires hearing to LiveKit, S14-04 changes that in its own PR after #229 merges.
- **T2. Mixed stream and the ledger criterion.** Gemini Live gets one stream per speaking receiver, switched on the active receiver, not a blind mix. Labels come from #229's tile labels. The `meeting-live-check` criterion becomes two levels:
  - L1 (S14-07): one tester, three turns, reply start within 3 s with the configured gate;
  - L2 (#229's three speakers and ten turns): recorded, not required for the release claim.
- **T3. Gate in meetings.**
  - S14-04 builds the realtime governor for meetings and a 16/24 kHz PCM gate.
  - `strict` stays the default. The check records the latency it measures, and a `strict` miss of the 3-second budget is reported, not hidden.
  - `listen=addressed` is enforced in code: the model is fed only after a name hit in the transcript, or while a conversation is active.
- **T4. Booked means joined.**
  - The marker counts only when the event id is in this receptionist's own booking store.
  - D50 limits and dismissals still apply.
  - The booking calendar is read through a new `listEvents` capability on the booking adapter, not by reaching into its grant.
- **T6. One profile, one meeting.** The meet-browser joiner takes one meeting at a time per receptionist, documented and enforced. The shown name is the account's name; per-persona display names are a later ticket.
- **C1.** Resolved by OD2: no password in Cardea by default.
- **C2. Scripted setup.**
  - The summary lists every protected key with its old and new value.
  - Secret values are never read from the file; they are typed at the prompt one by one.
  - D41-class changes (responding, level, adapters, rules, recording default, secrets) each keep their own confirmation inside the run.
  - Over the API, one pending approval lists all of this, and `cardea approve` re-shows it at the terminal.
- **C3. Surfaces.**
  - `meetings.joiners.status`, `doctor --meetings`: read, all surfaces.
  - `meetings.joiners.sign_in`: CLI only, with a written exclusion (a person's local action, D27).
  - `setup.apply`: approval_required, all surfaces.
  - `check live meeting`: CLI only, with a written exclusion (it books real meetings).
  - `setup chrome`: confirmed, CLI and API.
- **C4. Display as a capability.** `display` is a real capability with a descriptor, a wizard step and settings. Changing it is approval-required; choosing `desktop` needs a terminal.
- **C5. Fixtures.**
  - Store reduced fixtures (structure, roles and the class or attribute hooks the code uses), not raw Google markup.
  - A `scripts/verify` check fails on anything that looks like an address, a meeting code, a profile picture URL or a name not on an allowlist.
- **P1.** Raised as OD1 and OD2 above, with full context. Both keep the written rules except "no virtual display".
- **P2.** Resolved by OD4.
