# Joining meetings from a calendar invite: plan for epic 3

Planned 2026-12-13 (ticket PANT-2194). Epic file: `.pHive/epics/cardea-s2-meetings/epic.yaml`. Stories: `stories/j3-*.yaml`. Grill record: `docs/grill-record.md`. Decisions referenced: D8, D10, D17, D21, D22, D24, D26, D27, D29, D30, D31, D32, D33, D35, D38, D41, D42, D43, D44, D45, D46, D47 in `docs/deep-dive/02-decisions-and-open-questions.md`. Research used: `.pHive/epics/cardea-s0-foundation/docs/reuse-brief.md` sections 8 (meetings) and 9 (calendar), and `docs/handoff-epic-2.md`.

## 1. Goal

A receptionist handles a calendar invite and joins the meeting by itself, then holds the conversation there (D35, the second headline capability). At the end of this epic:

1. A receptionist reads one calendar the operator connected from the wizard, and picks out the events that are invitations to it.
2. For an invitation from an organiser the operator trusts, it joins at the start time with no operator step. Any other invitation is held for the operator, who approves or declines it (hold by default).
3. It joins in the order D33 fixed: by dialling the meeting's phone number when the invitation carries one, otherwise through a browser-join bot, otherwise through a hosted bot service. Each is an adapter behind one meeting-join contract with a shared conformance suite, frozen after the three pass it (D24).
4. In the meeting it says what it is before anything else, holds the same screening conversation as on a call, and ends by bringing the operator in or by taking a message, then leaves.
5. The operator can also tell it to join a meeting by a link or a dial-in number, and to leave one, from the CLI, the operator API, the MCP server and the operator UI (D27).
6. Invitation text, organiser names, participant names and meeting chat are data. None of it reaches the model as an instruction, and the invitation's title and description do not reach the model at all (D38, D42).
7. Three calendar adapters pass one calendar contract (read side): a secret calendar-feed address, CalDAV, and Google Calendar.

## 2. Where the code stands today (read on `dev` at `7e3e359`, 2026-12-13, and checked again after merging `dev` at `635d5bf`)

| Area | State | Consequence for this epic |
|---|---|---|
| Channel contract (`apps/receptionist/src/contracts/channel.ts`) | `LiveChannelAdapter` is the channel base plus `forward(...)` and an optional `forwardNow(...)`. It has no way to start a session from Cardea's side: no join, no leave, no outbound call. | The join contract is new, and lives in the application beside the channel contract (section 4.1). |
| Channel traits (`packages/conversation/src/turn.ts`) | `ChannelFeature` already holds `can_join_meeting`; `ContactRef` is a contact id and an assurance (`claimed`, `carrier_attested`, `verified`). `docs/adapters.md` says a phone call and a meeting are both a `channel` of kind `live`, and that no capability id `meetings` exists. | The engine gains nothing. The outline's open question ("does the meeting-join contract move into the engine") is answered no (section 4.1). |
| Conversation host (`apps/receptionist/src/channels/host.ts`) | One host for every channel: `begin({ channelSessionRef, contact, mode })`, modes `screen` and `message_only`; screening policy, guard, monitor, limits, recording and memory hang off it. | A meeting conversation goes through the same host. No second conversation path is built. |
| Phone channel (`adapters/channel/phone-twilio/`) | Traits `live` with `audio` and `dtmf`. Five public routes. Its own comment says the channel never calls the carrier's API: every step is TwiML returned to a webhook. It holds an auth token in its own secret namespace (the wizard copies it from the number adapter's account). | Dialling in needs the first outbound call in the code base: one carrier API call, made by this adapter, plus one new route for the outbound leg (section 4.3). |
| Numbers (`contracts/numbers.ts`, `adapters/numbers/twilio/`) | `connect`, `search`, `buy`, `list`, `bind`. Nothing places a call. | Unchanged. The outbound call belongs to the channel adapter, not to `numbers`. |
| Voice runtime (`contracts/voice-runtime.ts`) | `attach({ sessionId, contact, conversation, onEvent })`, optional `speak`, `dispose`. Two adapters: carrier speech and LiveKit. | Dial-in reuses the runtime of the phone path as it is. Browser and hosted joins exchange text turns with their service and do not need a new runtime (section 4.4). |
| Calendar | The capability id `calendar` is reserved (`capabilities.ts`, `docs/adapters.md`: "Reading and writing a calendar", adapters: none). No contract file, no adapter. Epic 2's outline story `calendar-fallback` has status `later` and was not built. | This epic builds the calendar contract's read side and three adapters (section 4.5). The write side (booking) stays with the booking work. |
| Settings (`settings/schema.ts`, `settings/protected.ts`) | `adapters` is a record of capability to one adapter choice. The settings document is a strict object. Protected keys are the blocks `recording` and `safety`: only a person answering the CLI prompt changes one, whatever the value. | One calendar per receptionist fits `adapters.calendar` as it is. Meeting settings need a new optional top-level key `meetings` and a new protected block (section 4.6). |
| Public routes (`public/mount.ts`, `core/main.ts`) | An adapter declares route templates; the core binds them under `/hooks/<routeId>/<suffix>` and `/ws/<routeId>/<suffix>`. A bound route is served only through the single adapter chosen for its capability. Suffixes are lower-case letters, digits and hyphens. | The dial-in route is added to the phone adapter and needs nothing new. The hosted bot is a second channel adapter with routes, which the lookup refuses today (section 4.4). The channels plan (epic 4) has the same need. |
| Contact identity (`contracts/contact.ts`) | `deriveContactId(salt, kind, normalised)`; kinds `phone`, `console`, `voice-local`, `local`. | A new kind `meeting` (section 4.8). |
| Recording (`recording/`, `docs/recording.md`) | Paths `phone`, `browser_voice`, `terminal`. Audio is the carrier's recording. A fixed announcement; a caller's "stop recording" is caught by code and is final for the call; the operator has `calls.recording.stop` and `calls.recording.start`. | A new path `meeting` with its own default, off (section 4.9). |
| Operations (`operations/ops/*.ts`) | 44 operations, 7 of them approval-required. `cardea approve <id>` at a terminal is the only way an approval takes effect. The parity test covers CLI, API and MCP. | New operations under `meetings.*` on all three surfaces (section 4.10). |
| Events (`events/types.ts`, `docs/events.md`) | One typed stream; `data` holds ids, enums, numbers and booleans only, free text goes under `untrusted`. No event says a join is under way. | One new event type, `meeting.state` (section 4.2). |
| Conformance (`apps/receptionist/test/conformance/`) | Suites for `numbers` and `voice-runtime`; `defineConformance` in the engine's testing module. | Two new suites: `meeting-join` and `calendar`. |
| Migrations | Receptionist database `0001_core` to `0009_recording_restarts`. The channels plan (epic 4, open pull request) names `0010_contact_links` and `0011_a2a_peers`. | The `meetings` table takes the next free number at build time (section 10). |
| Operator UI (`apps/operator-ui/src/screens/`) | Screens for the live panel, calls, messages, approvals, settings, talk and devices. A browser notification exists for "a call has started". | One new screen, Meetings, and a notice when a meeting is held or the operator is asked in (section 4.11). |

## 3. Architecture

```
 calendar (operator's)            operator: CLI / API / MCP / UI
        |                                   |
        v                                   v
 CalendarAdapter (read)            meetings.join / approve / leave
 ics-feed | caldav | google                 |
        |  selected events only             |
        v                                   |
 invite parser (code, no model)             |
  links by platform, dial-in + digits       |
        |                                   |
        v                                   v
 +---------------------- meetings store (one receptionist) ----------------------+
 |  held | scheduled | joining | in_meeting | ended | missed | cancelled | ...   |
 +--------------------------------------------------------------------------------+
        |  join policy (code): organiser trusted? caps? number allowed?
        v
 scheduler --(start time)--> meeting runner
                               |  picks the first joiner that can take the target
                               v
        +----------------------+-----------------------+
        |                      |                       |
 channel.phone-twilio   channel.meet-browser    channel.meet-hosted
 (dial-in, tier A)      (joinly sidecar, B)     (hosted bot service, C)
        |                      |                       |
        +----------------------+-----------------------+
                               |  joined
                               v
            fixed announcement (code)  ->  ConversationHost.begin(...)
                               |            screening policy, guard, monitor,
                               v            limits, recording, memory (as on a call)
                    outcome: operator brought in | message taken
                               |
                               v
                        leave, record, events
```

The model sees only what participants say in the meeting, as `party` turns. Everything left of the runner is code.

## 4. Design

### 4.1 The meeting-join contract

The contract is application code: `apps/receptionist/src/contracts/meeting.ts`. The engine already carries the one thing it needs to know, the feature name `can_join_meeting`, and gets nothing else: when to join, whom to trust and what to announce are receptionist logic (D22).

A live channel adapter that declares `can_join_meeting` also implements:

```ts
type MeetingPlatform = 'zoom' | 'google_meet' | 'teams' | 'webex' | 'unknown';

interface MeetingJoinTarget {
  platform: MeetingPlatform;
  link?: string;                                // validated by the invite parser, never fetched by Cardea's core
  dialIn?: { e164: string; digits: string };    // digits: 0-9, * and #, and pauses
  displayName: string;                          // always ends "(AI assistant)"
}

type JoinResult =
  | { state: 'joined'; channelSessionRef: string }
  | { state: 'waiting' }                         // lobby or "waiting for host"; the runner bounds the wait
  | { state: 'refused'; reason: JoinRefusal }    // not_admitted, locked, sign_in_required, removed
  | { state: 'failed'; reason: JoinFailure };    // unreachable, bad_target, provider_error, no_answer

interface MeetingJoiner {
  canJoin(target: MeetingJoinTarget): boolean;   // offline: does this adapter take this kind of target
  join(req: { meetingId: string; target: MeetingJoinTarget; signal: AbortSignal }): Promise<JoinResult>;
  leave(meetingId: string, reason: LeaveReason): Promise<void>;   // idempotent
}
```

The adapter reports what happens after a join (admitted from the lobby, removed, the meeting ended, participants present where the platform says so) through one callback the runner hands it. Reasons are closed enums; a provider's own error text never leaves the adapter except as an `untrusted` field.

Three adapters satisfy D24: dial-in (`channel.phone-twilio`), browser join (`channel.meet-browser`) and hosted bot (`channel.meet-hosted`). The suite is `apps/receptionist/test/conformance/meeting-join.suite.ts`, written with `defineConformance`, and its first subject is a scripted joiner kept under `apps/receptionist/test/support/`. The suite covers: join to joined; a bounded wait; refusal and failure reasons; `leave` twice; abort during `join`; no session begun before `joined`; nothing spoken before the runner's announcement; and no secret or meeting link in any log line or event.

### 4.2 The meeting runner

`apps/receptionist/src/meetings/runner.ts` is the only code that calls a joiner. For one meeting it:

1. asks each configured joiner, in the configured order, whether it can take the target, and uses the first that can; if that one fails with `unreachable` or `provider_error`, it tries the next once;
2. calls `join`, and bounds a `waiting` state with `meetings.admit_wait_seconds` (default 300), after which it leaves with `not_admitted`;
3. on `joined`, has the fixed announcement of section 4.9 spoken by code, then calls `ConversationHost.begin` with the meeting contact (section 4.8);
4. ends the meeting session and calls `leave` when a leave rule fires (section 4.9);
5. publishes `meeting.state` events and writes the store row at each change.

`meeting.state` is a new event type on the existing stream: `data` holds the meeting id, the state (`joining`, `waiting`, `in_meeting`, `left`, `failed`), the joiner's adapter id and a reason enum. The title, organiser and link are not in it.

An adapter never calls the conversation host; the runner does.

### 4.3 Tier A: dialling in

`channel.phone-twilio` gains the feature `can_join_meeting` and the joiner methods. It takes a target that has `dialIn`.

- **The call.** One carrier API call creates an outbound call from the receptionist's own number to the meeting's number, pointing at a new public route of the same adapter (suffix `meeting-voice`). This is the first place the adapter calls the carrier, so the story starts with a build-time check of exactly how the carrier sends the digits after the call is answered and whether its conversation relay runs on an outbound leg; the plan assumes both and is not verified (section 7).
- **The digits.** The meeting id and passcode are sent as tones with pauses. The digit string holds only `0-9`, `*`, `#` and pause marks; anything else was already refused by the parser, and the adapter checks again.
- **The settle gate.** A conference bridge speaks prompts ("enter your meeting id", "you are the first participant"). Until the digits have been sent and a settle time has passed (`meetings.dial_in.settle_seconds`, default 8), nothing heard is a turn and nothing is spoken. `joined` is reported after the settle time. Bridge prompts heard later are ordinary `party` speech and can change no rule.
- **The number policy.** Enforced twice, in the join policy and in the adapter: the number must parse as a valid number, its country must be in `meetings.dial_in.allowed_countries` (default: the country of the receptionist's own number), and it must not be of a premium-rate or shared-cost type (`libphonenumber-js` number types, already a dependency). A dial-in number in an invitation is the one place an outsider can make Cardea spend the operator's money, so the default is narrow.
- **Cost bounds.** The call carries the carrier's own time limit, set to the meeting's maximum duration, so a lost process cannot leave a call open. Joins per day are capped (section 4.7).
- **Bringing the operator in.** The existing forward bridges the operator's phone into the call. On this leg that puts the operator in the meeting by phone.
- **Limits of the tier.** One mixed audio stream: no participant names, no meeting chat, phone-quality audio. It works only when the organiser's plan gives a dial-in number.

### 4.4 Tiers B and C: joining by link

Both take a target that has a `link` and exchange text turns with their service: the service transcribes what participants say and speaks the reply. So neither needs a new voice runtime, and both hand the runner a speaker label with each turn where the platform gives one. A speaker label is kept with the notes as an `untrusted` field for the operator; it is not given to the model and it is never an identity.

- **Tier B, `channel.meet-browser`.** A thin client of a browser-join sidecar. The plan names joinly (MIT, a headless browser in a container, driven over MCP; the MCP client package is already a development dependency of the repository). The sidecar has no authentication of its own, so it must listen on loopback only; the wizard prints one pinned `docker run` command bound to `127.0.0.1` and the doctor check refuses any other address. Cardea does not start containers. The story begins with a build-time check (licence, pinned image, tool names, how speech in and out is configured) and stops with `needs-operator` if the check fails; Attendee (Elastic License 2.0, over HTTP only, never bundled) is the named alternative and the choice is the operator's (question Q4).
- **Tier C, `channel.meet-hosted`.** A client of a hosted meeting-bot service. The plan names Recall.ai (closed, priced per hour). The key comes from a wizard step with masked input (D45). The service calls back with status and transcript events, so the adapter declares public routes and verifies the service's signature on the raw body; the reply is spoken through Cardea's `tts` capability and sent to the service. The story begins with the same build-time check of the service's current API. The wizard step states plainly that meeting audio goes to this third party.
- **The route lookup.** A bound public route is served today only through the one adapter chosen for the capability. `j3-hosted-bot-join` extends the app's lookup so that a route bound by an adapter listed in `meetings.joiners` is served by that running instance. The channels plan makes the same change for its `channels` list; whichever story lands second adds its list to the lookup the first one wrote and does not write a second one.
- **Bringing the operator in.** There is no call to bridge. The receptionist tells the meeting it is asking the operator to join, the operator gets a notice with a way to open the meeting, and the receptionist waits `meetings.operator_wait_seconds` (default 120). When the operator says they are in (`meetings.leave` with reason `handed_over`) or the wait runs out, it takes a message if the operator did not come, and leaves.

Joiners other than the phone channel are listed in `meetings.joiners` and are started by one module, `apps/receptionist/src/meetings/joiners.ts`. A joiner that fails to start is reported by `doctor` and `status` and does not stop the others.

### 4.5 The calendar, read side

`apps/receptionist/src/contracts/calendar.ts` holds the read half of the calendar contract:

```ts
interface CalendarEvent {
  uid: string; recurrenceId?: string;            // one row per occurrence
  start: string; end: string;                    // instants, UTC
  status: 'confirmed' | 'tentative' | 'cancelled';
  sequence: number;                              // rises when the organiser changes the event
  organiser?: { address: string };
  attendees: Array<{ address: string }>;
  text: { summary: string; description: string; location: string };   // untrusted
  conference?: Array<{ kind: 'link' | 'phone'; value: string; digits?: string }>;  // structured, where the provider has it
}

interface CalendarReader {
  list(window: { from: string; to: string }, signal: AbortSignal): Promise<CalendarEvent[]>;
}
```

- **Three adapters (D24).** `calendar.ics-feed` reads a secret calendar-feed address (the "secret address in iCal format" most calendar services give): no app registration and no sign-in flow, which makes it the standalone-first choice. `calendar.caldav` reads a CalDAV calendar with an app password. `calendar.google` reads Google Calendar with a read-only scope and uses its structured conference fields. Microsoft Graph and invitations that arrive by email are deferred (section 8).
- **One calendar per receptionist**, chosen with the existing `settings.adapter` operation (approval-required, as changing any adapter is). The feed address, password and tokens are secrets in the adapter's own namespace and are entered only in the terminal.
- **Which events are invitations.** `meetings.select` is `attendee` (default: only events that list `meetings.invite_address` as an attendee) or `every_event` (for a calendar that is the receptionist's own). Everything else is dropped inside the calendar module before anything is stored or logged, so a private calendar's titles never enter Cardea's database, log, events or model input.
- **Reading is bounded.** A window of the next 7 days; a response size cap; `https` only, with one stated exception for a loopback or private address the operator confirmed in the wizard (a self-hosted calendar); no redirect is followed to another host; recurring events are expanded only inside the window; a malformed entry is skipped and counted, never fatal.
- **The conformance suite** (`test/conformance/calendar.suite.ts`) runs each adapter against a fake server in the repository: window, time zones, recurrence, a moved event, a cancelled event, the selection rule, the size cap, an unreachable server, and no secret in any log.

### 4.6 Settings

A new optional top-level key; a stored document without it parses as before.

```ts
meetings?: {
  auto_join: 'trusted_organisers' | 'anyone' | 'off';   // protected; default 'trusted_organisers'
  trusted_organisers: string[];                         // protected; changed by .add / .remove
  select: 'attendee' | 'every_event';                   // protected
  invite_address?: string;
  joiners: Array<{ id: AdapterId; settings: Record<string, unknown> }>;   // not settable; written by meetings.joiners.* only
  order: Array<'dial_in' | 'browser' | 'hosted'>;       // default as listed (D33)
  record_audio: boolean;                                // protected; default false
  listen: 'conversation' | 'addressed';                 // default 'conversation'
  dial_in: { allowed_countries: string[]; settle_seconds: number };   // allowed_countries is protected
  sync_minutes: number;                                 // default 5
  join_before_seconds: number; late_join_minutes: number;
  admit_wait_seconds: number; operator_wait_seconds: number;
  max_minutes: number;                                  // default 60
  max_joins_per_day: number;                            // protected; default 8
  keep_days: number;                                    // default 30
}
```

The protected keys form a new block `meetings` in `settings/protected.ts` and follow the rule protected keys already have: a person answering the CLI prompt changes one, whatever the value, and over the API or MCP `settings.set` only creates a pending approval.

### 4.7 The join policy

`apps/receptionist/src/meetings/policy.ts` is a pure function from a stored meeting, the settings and today's counters to `join`, `hold` or `skip`, with a reason enum. No model is involved.

- An organiser address in a calendar event is what the calendar says, and anyone can send an invitation. It is treated as a claim. That is why the default joins by itself only for organisers the operator listed, and why an unknown organiser's invitation is held (`HOLD_FOR_REVIEW`), not joined and not declined.
- `auto_join: 'anyone'` joins every selected invitation; `'off'` holds every one.
- An approved or scheduled meeting whose organiser or way in changes afterwards goes back through the policy, and an approval does not carry over to the changed invitation.
- A held meeting that nobody approves by its start time plus the late-join window becomes `missed`. Nothing is sent to the organiser in either case: this epic never writes to the calendar and never replies to an invitation.
- Hard limits apply to every join, approved or not, and to the operator's own `meetings.join`: joins per day, one meeting at a time per receptionist (a second overlapping meeting is `skip` with reason `busy`; a phone call in progress does not block a link join), the dial-in number policy, the link allow-list, and the maximum duration.
- An invitation with neither a usable link nor an allowed dial-in number is `skip` with reason `no_way_in`, shown to the operator.

### 4.8 The invitation parser, and who the meeting is

`apps/receptionist/src/meetings/invite/` is pure code with no network and no model.

- **Links.** A link is accepted only if its scheme is `https` and its host matches the fixed list for a platform (Zoom, Google Meet, Microsoft Teams, Webex). The parser never fetches a link and never follows a shortener or a "safe link" wrapper; a wrapped link is unwrapped only where the real address is a readable parameter and then checked against the same list. Anything else is not a link.
- **Dial-in.** A phone number and a digit string are taken from structured conference fields where the adapter has them, otherwise from the recognised dial-in patterns of the supported platforms. The digit string is normalised to `0-9`, `*`, `#` and pauses.
- **Size and shape.** Input length is capped; the patterns are linear-time; the output is a closed structure, with no free text from the invitation in it.
- **The meeting contact.** A new `ContactIdKind`, `meeting`, derived from the event's `uid` (so every occurrence of one series is one contact) or, for an operator's own join, from the normalised link or number. Its assurance is always `claimed`. With that assurance the existing rules already apply: no private memory is written, and no person's memory is read. A participant's name is never a contact.

### 4.9 Behaviour in the meeting

- **Announcement.** The first thing said after joining is a fixed sentence spoken by code: that this is an AI assistant, on whose behalf, and that it keeps notes of the conversation. It cannot be turned off or reworded by a setting, and the display name on link joins always ends "(AI assistant)". If recording is on, the recording announcement follows, as on a call.
- **Recording (D26).** Notes (the transcript and the summary) are kept as for a call. Audio is recorded only when `meetings.record_audio` is on (off by default, and independent of the call default) and the joiner can record. Any participant saying "stop recording" stops it, by the existing detector, and that is final for the meeting. The operator's `calls.recording.stop` and `calls.recording.start` work on a meeting session. `RecordingPath` gains `meeting`.
- **Listening.** `conversation` (default): every utterance is a turn, as on a call; right for a meeting between the receptionist and one guest, which is the screening case. `addressed`: an utterance is passed to the model only when it names the receptionist or follows its own question within a short window; everything else is transcribed for the notes with no model call. The gate is code.
- **Purpose.** The screening policy is the receptionist's own, with one fixed line added by code: this is a meeting the receptionist was invited to, and the outcome is to bring the operator in or to take a message. The invitation's title and description are not given to the model.
- **Meeting chat.** Not read in this epic. Where a joiner delivers chat anyway, the adapter drops it.
- **Leaving.** The receptionist leaves when: the conversation reached its outcome; the scheduled end plus 5 minutes passed; `max_minutes` passed; it has been alone, or nothing has been said, for the silence limit; it was not admitted; a participant asks it to leave (a fixed-phrase detector in code, as for "stop recording"); the operator ran `meetings.leave` or took the session over and ended it; or the platform removed it. Each is a reason enum on the record.
- **The record.** A meeting conversation is stored as a call record with channel kind `live` and path `meeting`, so `calls.list`, `calls.show`, messages, the live panel and takeover work on it unchanged.

### 4.10 Operations (D27)

| Operation | What it does | Class |
|---|---|---|
| `meetings.list <slug>` | Upcoming, held, current and past meetings: id, start, state, platform, way in, reason. Title and organiser under `untrusted`. | read |
| `meetings.show <slug> <id>` | One meeting, with its history of states. The link is shown only as its platform and a masked form. | read |
| `meetings.sync <slug>` | Reads the calendar now. | plain |
| `meetings.approve <slug> <id>` | Releases a held meeting so it is joined at its start. | confirmed (question Q3) |
| `meetings.decline <slug> <id>` | Marks a meeting not to be joined. | confirmed |
| `meetings.join <slug> (--link <url> or --dial <number> --digits <digits>)` | Joins now, through the same parser, policy limits and runner. | confirmed |
| `meetings.leave <slug> <id>` | Leaves a meeting in progress or cancels a join under way. | plain |
| `meetings.joiners.add <slug> <adapter-id>` | Adds a link joiner, running its wizard step. | approval-required (changing adapters) |
| `meetings.joiners.remove <slug> <adapter-id>` | Removes it and deletes its secrets. | confirmed |

Each is one operation in the operations layer and appears on the CLI, the API and the MCP server; the parity test stays green with its exclusion list unchanged.

### 4.11 Operator UI

One new screen, Meetings: what is coming up and how it will be joined, what is held with Approve and Decline, what was missed or skipped and why, a "Join a meeting" form (link or number), and Leave on the current one. A meeting in progress appears in the existing live panel with a meeting badge, and takeover works as on a call. Titles, organiser addresses and speaker labels are rendered as text. The existing notification gets two more causes: a meeting was held for review, and the receptionist is asking the operator to join.

### 4.12 What needs a human in the terminal (D41)

| Operation or setting | Why |
|---|---|
| `settings.adapter` for `calendar` (exists) | Changes an adapter and enters its secret. |
| `meetings.joiners.add` | Adds an adapter, and for the hosted bot a secret and a third party that hears meetings. |
| `meetings.auto_join`, `meetings.select` (protected keys) | Decide which invitations are joined with no person involved. |
| `meetings.trusted_organisers.add` and `.remove` (protected keys) | Widen or change who can make the receptionist join by itself. |
| `meetings.record_audio` (protected key) | A recording default (D41 names these). |
| `meetings.dial_in.allowed_countries`, `meetings.max_joins_per_day` (protected keys) | Bound what an invitation can make the operator pay for. |

`meetings.approve`, `meetings.decline`, `meetings.join` and `meetings.joiners.remove` are confirmed operations: one meeting, or a narrowing. Whether approving one held meeting should need the terminal instead is question Q3. A typed confirmation is never used in place of an approval for the rows of this table.

### 4.13 Words used in this plan

- **Invitation**: a calendar event selected by `meetings.select`. **Meeting**: one row of the meetings store, from an invitation or from an operator's `meetings.join`.
- **Target**: the way in, a link or a dial-in number with digits.
- **Joiner**: a live channel adapter with `can_join_meeting`. **Tier A, B, C**: dial-in, browser join, hosted bot (D33).
- **Held**: waiting for the operator's approval. **Missed**: the time passed with no join. **Skipped**: policy decided not to join.
- **Trusted organiser**: an address in `meetings.trusted_organisers`.
- **Runner**: the code that takes one meeting from join to leave.

## 5. Reused versus built

| Need | Reused | Built here |
|---|---|---|
| Conversation in the meeting | The engine, the conversation host, screening policy, guard, monitor, limits, memory, call records, live panel, takeover | The fixed purpose line, listening gate, leave rules |
| Dial-in | The phone channel, its voice runtime, the carrier SDK already pinned, `libphonenumber-js` | One outbound call, the digits and settle gate, the number policy |
| Browser join | joinly as a sidecar (not bundled), the MCP client package | A thin adapter, the wizard step, the doctor check |
| Hosted bot | The service's HTTP API, Cardea's `tts` capability, public route binding and tunnel | A thin adapter, signature check, the route lookup for a second adapter |
| Calendar | An iCalendar parser and a CalDAV client from npm, chosen and pinned at build time (candidates seen on 2026-12-13: `ical.js` 2.2.1 MPL-2.0, `node-ical` 0.27.7 Apache-2.0, `tsdav` 2.5.2 MIT); Google's HTTP API | The contract, the selection rule, three thin adapters, the suite |
| Approvals, settings, wizard, operations, events | As they are | New keys, operations and one event type |

Rejected, as in the reuse brief: Google's Meet Media API, Zoom RTMS (receive only), a native Teams bot, listen-only note takers.

## 6. Stories, waves and order

Tracks: **M** meeting contract and behaviour, **I** invitations and policy, **C** calendar, **J** joiners, **U** operator UI, **A** acceptance.

| Wave | Story | Track | Size | Depends on |
|---|---|---|---|---|
| J3-W0 | `j3-meeting-join-contract` | M | large | none |
| J3-W0 | `j3-invite-parser` | I | medium | none |
| J3-W0 | `j3-calendar-contract-ics` | C | large | none |
| J3-W1 | `j3-meetings-store-policy-ops` | I | large | contract, parser |
| J3-W1 | `j3-dial-in-join` | J | large | contract, parser |
| J3-W1 | `j3-calendar-caldav` | C | medium | calendar contract |
| J3-W1 | `j3-calendar-google` | C | medium | calendar contract |
| J3-W2 | `j3-invite-auto-join` (headline, D35) | I | large | store and policy, calendar contract, parser, contract |
| J3-W2 | `j3-meeting-screening` | M | large | dial-in, store and policy, contract |
| J3-W2 | `j3-browser-join` | J | large | contract, store and policy |
| J3-W2 | `j3-hosted-bot-join` | J | large | contract, store and policy |
| J3-W3 | `j3-meetings-ui` | U | medium | store and policy, auto-join, screening |
| J3-W4 | `j3-meeting-acceptance` | A | medium | every story |

Critical path: `j3-meeting-join-contract` → `j3-meetings-store-policy-ops` → `j3-invite-auto-join` → `j3-meetings-ui` → `j3-meeting-acceptance`. The headline can be shown end to end, against the scripted joiner and a fake calendar, as soon as `j3-invite-auto-join` merges; with a real phone bridge as soon as `j3-dial-in-join` has merged too.

Stories of one wave do not edit the same lines: each registers its operations in its own file, adds its own conformance subject file, and adds its own lines to the shared one-line-per-item lists after merging `origin/dev`.

## 7. Risks

| Risk | Effect | What the plan does |
|---|---|---|
| A forged or unwanted invitation makes the receptionist join | It speaks in a stranger's meeting, or is used to listen | Organiser is a claim; unknown organisers are held; default selection is "invited as an attendee"; caps; the announcement cannot be turned off |
| An invitation's dial-in number is a premium-rate or foreign number | The operator pays (toll fraud) | Country allow-list defaulting to the receptionist's own country, number-type deny list, checked in policy and in the adapter, carrier time limit, joins per day |
| Text in the invitation is written to steer the model | Prompt injection | The title and description never reach the model; the parser's output is a closed structure |
| A participant, or the bridge's own voice prompts, try to steer it | Override, loops | The existing three layers; settle gate; new adversarial cases in the catalogue; leave rules in code |
| A private calendar's contents leak | Private titles in the database or logs | Unselected events are dropped before storage or logging; a test scans for them |
| The receptionist joins twice, or a restart loses a join | Double presence or a missed meeting | One claimed row per occurrence; restart recovery; late-join window |
| Platform terms restrict automated participants (tier B) | The operator's account or the meeting host objects | Tier B is never on by default; the wizard states it; dial-in is first; question Q4 |
| The browser sidecar has no authentication | Anything on the network could drive it | Loopback only, checked by `doctor`; pinned image |
| The hosted service hears meeting audio | Data leaves the operator's machine | Never chosen by default; stated in the wizard; question Q5 |
| A provider changes its join flow or API | A joiner stops working | Thin adapters behind one contract and a fallback order; failures are reasons the operator sees |
| Consent law for recording differs by place | Recording without the consent a place requires | Audio off by default; the announcement always; any participant can stop it; the guide tells the operator the choice is theirs |

**Not verified when this plan was written.** No carrier, meeting platform, bot service or calendar service was called. In particular: that the carrier's outbound call accepts a digit sequence and runs its conversation relay on an outbound leg; joinly's current tool names, licence state, image and how it is given speech services (a web search on 2026-12-13 found third-party listings saying MIT, tools to join and leave, speak and read a transcript, and no authentication; the repository itself was not read); the hosted service's current endpoints for transcripts and for speaking, and its webhook signature scheme; whether Zoom, Google Meet and Teams let a browser guest in without signing in; each platform's terms on automated participants; how fresh the large calendar services keep a secret feed address (delays of hours have been reported and would make the feed adapter miss late invitations); the npm packages beyond name, version and licence as `npm view` gave them on 2026-12-13. Each story that depends on one of these begins with a build-time check, records the evidence in its pull request, and raises `needs-operator` if the check fails.

## 8. Deliberately deferred

- Replying to an invitation (accept, decline, tentative) and any write to a calendar. Booking a meeting is the booking work's; this epic only reads.
- Microsoft Graph as a calendar adapter, and invitations that arrive by email (the `email` capability has no adapter yet).
- Reading or writing meeting chat, sharing a screen, video, reactions, raising a hand.
- Recognising who is speaking by voice; treating a participant as a known contact; reading a person's memory in a meeting.
- A second carrier for dial-in (the other carriers are epic 2's `later` stories), and LiveKit SIP for the outbound leg.
- Joining two meetings at once on one receptionist.
- A live-meeting check as a merge gate: the acceptance story documents one for the operator to run and does not block on it.
- Pantheon mode (approvals in Consus, people in Rolodex): behind the same interfaces, later (D9).
- Accounts, billing and metering of meeting minutes (D8).

## 9. Decisions for the operator

Each has a recommended answer; the stories are written to it. None blocks wave J3-W0.

| Id | Question | Recommended |
|---|---|---|
| Q1 | Which calendars first? | A secret calendar-feed address, CalDAV and Google. Microsoft and email invitations later. |
| Q2 | "Joins by itself" for whom? | Only for organisers the operator listed. Every other invitation is held for approval. The operator can widen it to anyone, in the terminal. |
| Q3 | May one held meeting be approved outside the terminal (operator UI, API, MCP in write mode) with a typed confirmation? | Yes. Approving one meeting is a sign-off, not a change of rules. Listing a trusted organiser stays terminal-only. |
| Q4 | Tier B: joinly as a sidecar the operator starts, off by default? | Yes, if the build-time check passes. Attendee is the alternative and cannot be bundled. |
| Q5 | Tier C: build the hosted-bot adapter now although it is paid and sends audio to a third party? | Yes: D24 wants three joiners before the contract is frozen. It is never a default and no test uses a live account. |
| Q6 | Meeting audio recording off by default, separate from the call default? | Yes. Notes are always kept. |
| Q7 | The announcement on joining cannot be turned off, and the display name always says "(AI assistant)"? | Yes. |
| Q8 | Which meeting platforms are recognised first? | Zoom, Google Meet, Microsoft Teams and Webex links; any platform by dial-in. |
| Q9 | May this epic start before epics 4 and 5 finish? | Yes. It shares two seams with epic 4 (the route lookup and the one-line lists), and each plan says the second to land adopts the first. |

## 10. Rules every story follows

- Branch `pant-<ticket-number>-<story-id>` from `dev`, pushed before the first edit; one pull request to `dev`; the body names the ticket and carries the tail of `scripts/verify` (ending `VERIFY OK <commit>`). The review closer merges after the Pantheon gate (D43, D44). No GitHub Actions.
- Failing tests first, named after the acceptance criterion. Tests use no network, `CARDEA_TEST=1`, and `TMPDIR` and `CARDEA_HOME` in a scratch directory outside the repository. Carriers, meeting platforms, bot services and calendars are tested against fakes in the repository, never a live service.
- Every command is an operation; the parity test (`apps/receptionist/test/control/parity.test.ts`) stays green with its exclusion list unchanged (D27). Each story registers its operations in its own file under `apps/receptionist/src/operations/ops/` and asserts them in its own test file.
- The widening settings and operations follow section 4.12. A typed confirmation is never used in place of an approval.
- Text from outside (invitation title, description and location, organiser and attendee addresses, speaker labels, a provider's error text) is data: never in model input except what a participant says, which is a `party` turn; an `untrusted` field to API and MCP clients; text and never HTML in the operator UI; never in a log line or in an event's `data`.
- An event that is not selected as an invitation is never stored, logged or published.
- An adapter never calls the conversation host; only the meeting runner does. Only the runner calls a joiner.
- The engine (`packages/conversation`) gains nothing in this epic (D22).
- The invitation parser and the join policy call no model and no network.
- A meeting link or a dial-in digit string is never written to a log or an event, and is shown to an operator only masked.
- New adversarial cases are added to `docs/research/conversation-safety-test-catalogue.md` with ids.
- A migration takes the next free number after merging `origin/dev` (`0001` to `0009` are taken; epic 4's plan names `0010` and `0011`). A story that merges after another renumbers its own unmerged file.
- The shared one-line-per-item lists (`ContactIdKind`, `apps/receptionist/src/adapters/index.ts`, `test/http/operator-routes.snapshot.json`, the command map in `test/operations/thin-wrappers.test.ts`, the inputs in `test/control/confirm.test.ts`) get the story's own lines, added after merging `origin/dev`.
- Fixtures use placeholder names, example domains, invented meeting ids and the fictional number range. No real calendar address, meeting link, token or personal data.
- Any package, image or service named in a story is checked at build time: name, exact version, licence, that it installs under `npm ci --ignore-scripts` where it is a package; the evidence goes in the pull request.
- Providers, keys, calendar addresses and any public address come from wizard steps, never operator prerequisites (D45).
