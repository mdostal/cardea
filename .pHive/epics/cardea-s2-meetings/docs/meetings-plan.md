# Joining meetings from a calendar invite: plan for epic 3

Planned 2026-12-13 (ticket PANT-2194), revised the same day after a first review found 32 problems, 9 of them blocking (`docs/grill-record.md` says what was changed for each). Epic file: `.pHive/epics/cardea-s2-meetings/epic.yaml`. Stories: `stories/j3-*.yaml`. Grill record: `docs/grill-record.md`. Decisions referenced: D8, D10, D17, D21, D22, D24, D26, D27, D29, D30, D31, D32, D33, D35, D38, D41, D42, D43, D44, D45, D46, D47 in `docs/deep-dive/02-decisions-and-open-questions.md`. Research used: `.pHive/epics/cardea-s0-foundation/docs/reuse-brief.md` sections 8 (meetings) and 9 (calendar), and `docs/handoff-epic-2.md`.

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
| Migrations | Receptionist database `0001_core` to `0009_recording_restarts`. Other epics add more while this one waits. | The `meetings` table takes the next free number at build time (section 10). |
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

The contract is application code: `apps/receptionist/src/contracts/meeting.ts`. The engine already carries the one thing it needs to know, the feature name `can_join_meeting`, and gets nothing else: when to join, whom to trust and what to announce are receptionist logic (D22). The adapter descriptor has no field for a channel's features and gets none: the application keeps a list of the channel adapter ids that join meetings, and a check compares each created instance with it.

This is the only definition. Every story uses these names, results and reasons, and adds none.

```ts
type MeetingPlatform = 'zoom' | 'google_meet' | 'teams' | 'webex' | 'unknown';

interface MeetingJoinTarget {
  platform: MeetingPlatform;
  link?: string;                                // validated by the invite parser, never fetched by Cardea's core
  dialIn?: { e164: string; digits: string };    // digits: 0-9, * and #, and pauses
  displayName: string;                          // always ends "(AI assistant)"
}

type JoinRefusal = 'not_admitted' | 'locked' | 'sign_in_required' | 'number_not_allowed';
type JoinFailure = 'unreachable' | 'bad_target' | 'provider_error';
type MeetingEnd  = 'removed' | 'ended' | 'lost';
type LeaveReason = 'outcome' | 'scheduled_end' | 'max_minutes' | 'silent' | 'asked_to_leave' | 'operator'
                 | 'handed_over' | 'not_admitted' | 'cancelled' | 'drain' | MeetingEnd;

type JoinResult =
  | { state: 'joined'; media: MeetingMedia }
  | { state: 'refused'; reason: JoinRefusal }
  | { state: 'failed'; reason: JoinFailure };

/** What was said and what happens in the meeting, once joined. */
type MeetingMedia = {
  onState(cb: (e: 'participant_joined' | 'alone' | MeetingEnd) => void): void;
  close(): Promise<void>;
} & (
  | { kind: 'text';                              // the service transcribes and speaks (browser, hosted)
      onUtterance(cb: (u: { text: string; speaker?: string }) => void): void;   // speaker is untrusted
      speak(text: string): Promise<void>;
      interrupt(): void }
  | { kind: 'runtime';                           // a voice runtime of its own (dial-in)
      attach(conversation: Conversation): Promise<void> }
);

interface MeetingJoiner {
  readonly abilities: { can_wait: boolean; labels_speakers: boolean; reports_participants: boolean };
  canJoin(target: MeetingJoinTarget): boolean;   // offline: does this adapter take this kind of target
  join(req: { meetingId: string; target: MeetingJoinTarget; signal: AbortSignal;
              onWaiting: () => void }): Promise<JoinResult>;                    // settles once, after any wait
  leave(meetingId: string, reason: LeaveReason): Promise<void>;                 // idempotent
}
```

Being made to wait (a lobby, or "waiting for the host") is reported through `onWaiting` while `join` is still open; the runner bounds it. Only `failed` with `unreachable` or `provider_error` lets the next joiner try. A provider's own error text never leaves the adapter except as an `untrusted` field.

Joiners of kind `text` share one conversation loop, `apps/receptionist/src/meetings/text-session.ts`: the turn queue, the silence tick, interruption, the closing line, the runtime id, and the output operator takeover needs. A joiner of kind `runtime` takes the conversation once and runs it in its own runtime.

Three adapters satisfy D24: dial-in (`channel.phone-twilio`), browser join (`channel.meet-browser`) and hosted bot (`channel.meet-hosted`). The suite is `apps/receptionist/test/conformance/meeting-join.suite.ts`, written with `defineConformance`, and its first subject is a scripted joiner kept under `apps/receptionist/test/support/`. A subject declares its abilities and the suite runs the cases for those. It covers: join to joined; a wait; refusal and failure reasons; `leave` twice; abort during `join`; nothing spoken before the conversation is handed over; and no secret or meeting link in any log line or event.

### 4.2 The meeting runner

`apps/receptionist/src/meetings/runner.ts` is the only code that calls a joiner. For one meeting it:

1. asks each configured joiner, in the configured order, whether it can take the target, and uses the first that can; if that one fails with `unreachable` or `provider_error`, it tries the next once;
2. calls `join`, and bounds the wait to be let in with `meetings.admit_wait_seconds` (default 300), after which it aborts and leaves with `not_admitted`;
3. on `joined`, calls `ConversationHost.begin` with the meeting contact (section 4.8). `begin` calls no model. Its opening line is the fixed announcement of section 4.9. Nothing heard before the announcement has been spoken is a turn, and no model is called for it. If `begin` refuses (for example, the recording choice was never made), the joiner leaves without speaking;
4. runs the conversation, through the shared text session or by handing it to the joiner's runtime;
5. ends the session and calls `leave` when a leave rule fires (section 4.9);
6. publishes `meeting.state` events and writes the store row at each change.

`meeting.state` is a new event type on the operator's stream. Its states are `held`, `scheduled`, `missed`, `cancelled`, `joining`, `waiting`, `in_meeting`, `operator_asked`, `left` and `failed`; `data` holds the state, the joiner's adapter id and a reason enum. Its envelope carries the meeting id where other events carry a session id, because most of these happen when no conversation exists. These are events, not the stored states of section 4.7: `waiting` and `operator_asked` are never stored, `left` is stored as `ended`, and `declined` and `skipped` are stored without an event. It never enters the live-call journal or the live list: a held meeting is not a call that never ends. The conversation itself has an ordinary session with the ordinary events. The title, organiser and link are not in it.

An adapter never calls the conversation host; the runner does.

### 4.3 Tier A: dialling in

`channel.phone-twilio` gains the feature `can_join_meeting` and the joiner methods. It takes a target that has `dialIn`.

- **The call.** One carrier API call creates an outbound call from the receptionist's own number to the meeting's number, pointing at a new public route of the same adapter (suffix `meeting-voice`). This is the first place the adapter calls the carrier, so the story starts with a build-time check of exactly how the carrier sends the digits after the call is answered and whether its conversation relay runs on an outbound leg; the plan assumes both and is not verified (section 7).
- **The digits.** The meeting id and passcode are sent as tones with pauses. The digit string holds only `0-9`, `*`, `#` and pause marks; anything else was already refused by the parser, and the adapter checks again.
- **The settle gate.** A conference bridge speaks prompts ("enter your meeting id", "waiting for the host"). Until the digits have been sent and a settle time has passed (`meetings.dial_in.settle_seconds`, default 8), nothing heard is a turn and nothing is spoken. A fixed list of phrases per platform, matched by code, decides what the bridge said: waiting for the host keeps the join open, a wrong id or passcode ends it as `failed: bad_target`. `joined` is reported when the time has passed and no such phrase was heard. A phrase on the list is never a turn, also later, and nothing is kept as a message or an outcome until a person has spoken after the announcement.
- **The number policy.** Enforced twice, in the join policy and in the adapter: the number must parse as a valid number, its country must be in `meetings.dial_in.allowed_countries` (default: the country of the receptionist's own number), and it must not be of a premium-rate or shared-cost type (`libphonenumber-js` number types, already a dependency). A dial-in number in an invitation is the one place an outsider can make Cardea spend the operator's money, so the default is narrow.
- **Cost bounds.** The call carries the carrier's own time limit, set to the meeting's maximum duration, so a lost process cannot leave a call open. Joins per day are capped (section 4.7).
- **Bringing the operator in.** The existing forward bridges the operator's phone to the leg Cardea is on; there is no conference. A fixed line says first that the operator is being called. While the operator is bridged the leave rules and the meeting's own time limit pause, and the leg ends when the operator hangs up.
- **Whose call it is.** A settings change builds a new adapter instance. Callbacks of a call go to the instance that placed it until the call ends.
- **The account.** Placing a call needs the carrier's account id, which the number adapter holds. It is passed in through the wiring, as for the recorder; without it this way in is not offered and `doctor` says why.
- **Limits of the tier.** One mixed audio stream: no participant names, no meeting chat, phone-quality audio. It works only when the organiser's plan gives a dial-in number.

### 4.4 Tiers B and C: joining by link

Both take a target that has a `link` and exchange text turns with their service: the service transcribes what participants say and speaks the reply. So neither needs a new voice runtime, and both hand the runner a speaker label with each turn where the platform gives one. A speaker label is kept with the notes as an `untrusted` field for the operator; it is not given to the model and it is never an identity.

- **Tier B, `channel.meet-browser`.** A thin client of a browser-join sidecar. The plan names joinly (MIT, a headless browser in a container, driven over MCP; the MCP client package is already a development dependency of the repository). The sidecar has no authentication of its own, so it must listen on loopback only; the wizard prints one pinned `docker run` command bound to `127.0.0.1` and the doctor check refuses any other address. Cardea does not start containers. The story begins with a build-time check (licence, pinned image, tool names, how speech in and out is configured) and stops with `needs-operator` if the check fails; Attendee (Elastic License 2.0, over HTTP only, never bundled) is the named alternative and the choice is the operator's (question Q4).
- **Tier C, `channel.meet-hosted`.** A client of a hosted meeting-bot service. The plan names Recall.ai (closed, priced per hour). The key comes from a wizard step with masked input (D45). The service calls back with status and transcript events, so the adapter declares public routes and verifies the service's signature on the raw body; the reply is spoken through Cardea's `tts` capability and sent to the service. The story begins with the same build-time check of the service's current API. The wizard step states plainly that meeting audio goes to this third party.
- **The route lookup.** A bound public route is served today only through the one adapter chosen for the capability. `j3-hosted-bot-join` extends the app's lookup so that a route bound by an adapter listed in `meetings.joiners` is served by that running instance. The channels plan makes the same change for its `channels` list; whichever story lands second adds its list to the lookup the first one wrote and does not write a second one.
- **Bringing the operator in.** There is no call to bridge. The receptionist tells the meeting it is asking the operator to join, publishes `operator_asked`, and waits `meetings.operator_wait_seconds` (default 120) with the conversation still open. The operator opens the meeting with `meetings.open`, the only operation that returns the link, and says they are in with `meetings.leave --handed-over`. When the wait runs out, a second conversation in mode `message_only` begins on the same media, as the phone does after a failed forward, it takes a message, the record says the operator was not reached, and it leaves.

Joiners other than the phone channel are listed in `meetings.joiners` and are started by one module, `apps/receptionist/src/meetings/joiners.ts`. A joiner that fails to start is reported by `doctor` and `status` and does not stop the others.

### 4.5 The calendar, read side

`apps/receptionist/src/contracts/calendar.ts` holds the read half of the calendar contract:

```ts
interface CalendarEvent {
  uid: string; originalStart: string;            // together they name one occurrence, also after it moved
  start: string; end: string;                    // instants, UTC
  status: 'confirmed' | 'tentative' | 'cancelled';
  sequence: number;                              // rises when the organiser changes the event
  organiser?: { address: string };
  attendees: Array<{ address: string }>;
  text: { summary: string; description: string; location: string };   // untrusted
  conference?: Array<{ kind: 'link' | 'phone'; value: string; digits?: string }>;  // structured, where the provider has it
}

interface CalendarReader {
  /** Always the whole window, never only what changed. */
  list(window: { from: string; to: string }, signal: AbortSignal):
    Promise<{ events: CalendarEvent[]; complete: boolean; skipped: number }>;
}
```

- **Three adapters (D24).** `calendar.ics-feed` reads a secret calendar-feed address (the "secret address in iCal format" most calendar services give): no app registration and no sign-in flow, which makes it the standalone-first choice. `calendar.caldav` reads a CalDAV calendar with an app password. `calendar.google` reads Google Calendar with a read-only scope and uses its structured conference fields. Microsoft Graph and invitations that arrive by email are deferred (section 8).
- **One calendar per receptionist**, chosen with the existing `settings.adapter` operation (approval-required, as changing any adapter is). The feed address, password and tokens are secrets in the adapter's own namespace and are entered only in the terminal.
- **What is missing from a read.** `complete` is false when an entry was malformed, the size cap cut the answer or a page failed. An event that is absent from a complete read is treated as cancelled; from an incomplete one, nothing is concluded.
- **Which events are invitations.** `meetings.select` is `attendee` (default: only events that list `meetings.invite_address` as an attendee) or `every_event` (for a calendar that is the receptionist's own). The calendar's wizard step asks for that address, so a wizard run alone is enough for an invitation to be found, and `doctor` fails when it is missing. Everything else is dropped inside the calendar module before anything is stored or logged, so a private calendar's titles never enter Cardea's database, log, events or model input.
- **Reading is bounded.** A window of the next 7 days; a response size cap; `https` only, with one stated exception for a loopback or private address the operator confirmed in the wizard (a self-hosted calendar); no redirect is followed to another host; recurring events are expanded only inside the window; a malformed entry is skipped and counted, never fatal.
- **The conformance suite** (`test/conformance/calendar.suite.ts`) runs each adapter against a fake server in the repository: window, time zones, recurrence, a moved event, a cancelled event, the selection rule, the size cap, an unreachable server, and no secret in any log.

### 4.6 Settings

A new optional top-level key; a stored document without it parses as before. One story, `j3-meeting-settings`, adds the whole block first, so the stories that read it do not wait for each other.

```ts
meetings?: {
  auto_join: 'trusted_organisers' | 'anyone' | 'off';   // protected; default 'trusted_organisers'
  trusted_organisers: string[];                         // protected; changed by .add / .remove
  select: 'attendee' | 'every_event';                   // protected
  invite_address?: string;                              // protected; asked by the calendar's wizard step
  joiners: Array<{ id: AdapterId; settings: Record<string, unknown> }>;   // not settable; written by meetings.joiners.* only
  order: Array<'dial_in' | 'browser' | 'hosted'>;       // protected; default as listed (D33)
  record_audio: boolean;                                // protected; default false
  listen: 'conversation' | 'addressed';                 // default 'conversation'
  dial_in: { allowed_countries: string[]; settle_seconds: number };   // allowed_countries is protected
  sync_minutes: number;                                 // default 5
  join_before_seconds: number; late_join_minutes: number;
  admit_wait_seconds: number; operator_wait_seconds: number;
  max_minutes: number;                                  // protected; default 60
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
- Each occurrence of a recurring meeting is decided, approved and joined on its own. Approving one approves no other.
- A held meeting that nobody approves by its start time plus the late-join window becomes `missed`. Nothing is sent to the organiser in either case: this epic never writes to the calendar and never replies to an invitation.
- Hard limits apply to every join, approved or not, and to the operator's own `meetings.join`: joins per day (`hold` with reason `daily_cap`), one meeting at a time per receptionist (a second overlapping meeting is `skip` with reason `busy`; a phone call in progress does not block a link join), the dial-in number policy, the link allow-list, and the maximum duration.
- An invitation with neither a usable link nor an allowed dial-in number is `skip` with reason `no_way_in`, shown to the operator.

### 4.8 The invitation parser, and who the meeting is

`apps/receptionist/src/meetings/invite/` is pure code with no network and no model.

- **Links.** A link is accepted only if its scheme is `https` and its host is a platform's domain or ends with a dot and that domain (Zoom, Google Meet, Microsoft Teams, Webex), so an organisation's or a region's own address is accepted and a look-alike such as `notzoom.us` is not. The parser never fetches a link and never follows a shortener. A known mail-protection wrapper is unwrapped once, only where the real address is a readable parameter, and the result is checked by the same rule. Anything else is not a link.
- **Dial-in.** A phone number and a digit string are taken from structured conference fields where the adapter has them, otherwise from the recognised dial-in patterns of the supported platforms. The digit string is normalised to `0-9`, `*`, `#` and pauses.
- **Size and shape.** Input length is capped; the patterns are linear-time; the output is a closed structure, with no free text from the invitation in it.
- **The meeting contact.** A new `ContactIdKind`, `meeting`, derived from the event's `uid` (so every occurrence of one series is one contact) or, for an operator's own join, from the normalised link or number. Its assurance is always `claimed`. With that assurance the existing rules already apply: no private memory is written, and no person's memory is read. So the second meeting of a series knows nothing of the first, and the record says so. Remembering a series would mean trusting an id the sender chose. A participant's name is never a contact.

### 4.9 Behaviour in the meeting

- **Announcement.** The first thing said after joining is a fixed sentence spoken by code: that this is an AI assistant, on whose behalf, and that it keeps notes of the conversation. It is repeated when the joiner reports that somebody joined; a dial-in cannot report that, so there it is repeated the first time the receptionist is addressed and every 15 minutes, and the guide says that a late arrival may not have heard it. It cannot be turned off or reworded by a setting, and the display name on link joins always ends "(AI assistant)". If recording is on, the recording announcement follows, as on a call.
- **Recording (D26).** Notes (the transcript and the summary) are kept as for a call. Audio is recorded only when `meetings.record_audio` is on (off by default, and independent of the call default) and the joiner can record. The meeting's own choice is passed to the recording host and checked before joining. Any participant saying "stop recording" stops audio and notes, by the existing detector, and that is final: the operator cannot start them again, as on a call. The operator's own `calls.recording.stop` and `calls.recording.start` work otherwise. `RecordingPath` gains `meeting`.
- **Listening.** `conversation` (default): every utterance is a turn, as on a call; right for a meeting between the receptionist and one guest, which is the screening case. `addressed`: an utterance is passed to the model only when it names the receptionist or follows its own question within a short window; everything else is transcribed for the notes with no model call. The gate is code, and code switches `conversation` to `addressed` for the rest of the meeting when the invitation lists more than two other attendees, a second speaker is heard, or the operator is an attendee. It never phones an operator who is expected in the meeting.
- **Limits.** A call's limits (5 minutes, 30 turns, 15 seconds of silence) would end every meeting early. A meeting gets its own finite set (D42): `max_minutes`; two turns per minute of it, counting only what is addressed to the receptionist; and 5 minutes of hearing nothing. Speech addressed to somebody else counts as activity and not as a turn.
- **Purpose.** The screening policy is the receptionist's own. The fixed rules say "answering calls" today, so a meeting uses a variant of them with its own text and version, chosen by code and never added as a context part: this is a meeting the receptionist was invited to, and the outcome is to bring the operator in or to take a message. The invitation's title and description are not given to the model.
- **Meeting chat.** Not read in this epic. Where a joiner delivers chat anyway, the adapter drops it.
- **Leaving.** The receptionist leaves when: the conversation reached its outcome; the scheduled end plus 5 minutes passed; `max_minutes` passed; it has been alone, or nothing has been said, for the silence limit; it was not admitted; a participant asks it to leave (a fixed-phrase detector in code, as for "stop recording"); the operator ran `meetings.leave` or took the session over and ended it; or the platform removed it. Each is a reason enum on the record.
- **The record.** A meeting conversation is stored as a call record with channel kind `live`, path `meeting`, the meeting id and the leave reason (two new columns), so `calls.list`, `calls.show`, messages, the live panel and takeover work on it unchanged.

### 4.10 Operations (D27)

| Operation | What it does | Class |
|---|---|---|
| `meetings.list <slug>` | Upcoming, held, current and past meetings: id, start, state, platform, way in, reason. Title and organiser under `untrusted`. | read |
| `meetings.show <slug> <id>` | One meeting, with its history of states. The link is shown only as its platform and a masked form. | read |
| `meetings.sync <slug>` | Reads the calendar now. | plain |
| `meetings.approve <slug> <id>` | Releases a held meeting so it is joined at its start. | confirmed, not on MCP (question Q3) |
| `meetings.decline <slug> <id>` | Marks a meeting not to be joined. | confirmed |
| `meetings.join <slug>` | Joins now, through the same parser, policy limits and runner. The link or number and digits are asked for at the prompt or read from a file, so they are in no command line; the confirmation names only the platform or the number. | confirmed, not on MCP |
| `meetings.leave <slug> <id> [--handed-over]` | Leaves a meeting in progress or cancels a join under way. | plain |
| `meetings.open <slug> <id>` | Returns the link, for the operator to open the meeting. | read (`read_sensitive`), not on MCP |
| `meetings.joiners.add <slug> <adapter-id>` | Adds a link joiner, running its wizard step. | approval-required (changing adapters) |
| `meetings.joiners.remove <slug> <adapter-id>` | Removes it and deletes its secrets. | confirmed |

Each is one operation in the operations layer and appears on the CLI, the API and, with three exceptions, the MCP server. `meetings.approve`, `meetings.join` and `meetings.open` are kept off MCP, beside the live-call controls that are already excluded for the same reason: the MCP server hands a client the exact confirmation text, so a client misled by a planted invitation could release it or place a paid call.

`meetings.join`, `meetings.leave` and `meetings.sync` act in the process that runs the service. Run from a separate terminal they are sent to the running service the way removing a receptionist is; with no service running the command says so and stores nothing.

The link and digits are kept in a table of their own, read by one module. Nothing in Cardea is encrypted at rest, so they are deleted when the meeting ends or will not be joined, and are left out of backups.

### 4.11 Operator UI

One new screen, Meetings: what is coming up and how it will be joined, what is held with Approve and Decline, what was missed or skipped and why, a "Join a meeting" form (link or number), and Leave on the current one. A meeting in progress appears in the existing live panel with a meeting badge, and takeover works as on a call. Titles, organiser addresses and speaker labels are rendered as text. "Open the meeting" asks for the link at that moment and does not keep it. The open page turns three `meeting.state` events into notifications: held for review, missed, and the receptionist is asking the operator to join. With no operator page open nothing is delivered; epic 4's notices are the later way to reach an operator who is away. Each operation the screen uses is added to the list of what a browser session may call.

### 4.12 What needs a human in the terminal (D41)

| Operation or setting | Why |
|---|---|
| `settings.adapter` for `calendar` (exists) | Changes an adapter and enters its secret. |
| `meetings.joiners.add` | Adds an adapter, and for the hosted bot a secret and a third party that hears meetings. |
| `meetings.auto_join`, `meetings.select`, `meetings.invite_address` (protected keys) | Decide which events are invitations and which are joined with no person involved. |
| `meetings.order` (protected key) | Could send a meeting's audio to the hosted third party first. |
| `meetings.trusted_organisers.add` and `.remove` (protected keys) | Widen or change who can make the receptionist join by itself. |
| `meetings.record_audio` (protected key) | A recording default (D41 names these). |
| `meetings.dial_in.allowed_countries`, `meetings.max_joins_per_day`, `meetings.max_minutes` (protected keys) | Bound what an invitation can make the operator pay for. |

`meetings.approve`, `meetings.decline`, `meetings.join` and `meetings.joiners.remove` are confirmed operations: one meeting, or a narrowing. Whether one held meeting may also be approved by an MCP client is question Q3. A typed confirmation is never used in place of an approval for the rows of this table.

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
| J3-W0 | `j3-meeting-settings` | I | small | none |
| J3-W0 | `j3-invite-parser` | I | medium | none |
| J3-W1 | `j3-calendar-contract-ics` | C | large | settings |
| J3-W1 | `j3-meetings-store-policy-ops` | I | large | contract, parser, settings |
| J3-W1 | `j3-dial-in-join` | J | large | contract, parser, settings |
| J3-W2 | `j3-calendar-caldav` | C | medium | calendar contract |
| J3-W2 | `j3-calendar-google` | C | medium | calendar contract |
| J3-W2 | `j3-invite-auto-join` (headline, D35) | I | large | store and policy, calendar contract, parser, contract |
| J3-W2 | `j3-browser-join` | J | large | contract, store and policy |
| J3-W2 | `j3-hosted-bot-join` | J | large | contract, store and policy |
| J3-W3 | `j3-meeting-screening` | M | large | auto-join, dial-in, store and policy, contract |
| J3-W4 | `j3-meetings-ui` | U | medium | store and policy, auto-join, screening |
| J3-W5 | `j3-meeting-acceptance` | A | medium | every story |

Critical path: `j3-meeting-join-contract` → `j3-meetings-store-policy-ops` → `j3-invite-auto-join` → `j3-meeting-screening` → `j3-meetings-ui` → `j3-meeting-acceptance`. Screening follows auto-join because both change the runner. The headline can be shown end to end, against the scripted joiner and a fake calendar, as soon as `j3-invite-auto-join` merges; with a real phone bridge as soon as `j3-dial-in-join` has merged too.

Stories of one wave do not edit the same lines: each registers its operations in its own file, adds its own conformance subject file, and adds its own lines to the shared one-line-per-item lists after merging `origin/dev`.

## 7. Risks

| Risk | Effect | What the plan does |
|---|---|---|
| A forged or unwanted invitation makes the receptionist join | It speaks in a stranger's meeting, or is used to listen | Organiser is a claim; unknown organisers are held; default selection is "invited as an attendee"; caps; the announcement cannot be turned off |
| An invitation's dial-in number is a premium-rate or foreign number | The operator pays (toll fraud) | Country allow-list defaulting to the receptionist's own country, number-type deny list, checked in policy and in the adapter, carrier time limit, joins per day |
| Text in the invitation is written to steer the model | Prompt injection | The title and description never reach the model; the parser's output is a closed structure |
| A participant, or the bridge's own voice prompts, try to steer it | Override, loops | The existing three layers; settle gate and a fixed list of bridge phrases that are never turns; new adversarial cases in the catalogue; leave rules in code |
| A private calendar's contents leak | Private titles in the database or logs | Unselected events are dropped before storage or logging; a test scans for them |
| The receptionist joins twice, or a restart loses a join | Double presence or a missed meeting | One claimed row per occurrence, named by uid and original start; restart recovery; late-join window |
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
| Q1 | Which calendars first? | A secret calendar-feed address, CalDAV and Google. This departs from D33, which named Cal.com, Google, Microsoft and CalDAV: the feed address is added because it needs no sign-in and works with most calendars; Microsoft, Cal.com and invitations by email come later. |
| Q2 | "Joins by itself" for whom? | Only for organisers the operator listed. Every other invitation is held for approval. The operator can widen it to anyone, in the terminal. |
| Q3 | You can release one held meeting in the operator UI, at the terminal or over the API. May an AI client connected over MCP also do it, or place a join? Such a client can supply the confirmation itself. | No. Approving one meeting is a sign-off by you, so the UI is enough and no terminal is needed, but an AI client that read a planted invitation must not be able to release it. Listing a trusted organiser stays terminal-only. |
| Q4 | Tier B: joinly as a sidecar the operator starts, off by default? | Yes, if the build-time check passes. Attendee is the alternative and cannot be bundled. |
| Q5 | Tier C: build the hosted-bot adapter now although it is paid and sends audio to a third party? | Yes: D24 wants three joiners before the contract is frozen. It is never a default and no test uses a live account. |
| Q6 | Meeting audio recording off by default, separate from the call default? | Yes. Notes are kept unless a participant asks to stop. |
| Q7 | The announcement on joining cannot be turned off, and the display name always says "(AI assistant)"? | Yes. |
| Q8 | Which meeting platforms are recognised first? | Zoom, Google Meet, Microsoft Teams and Webex links; any platform by dial-in. |
| Q9 | May this epic start before epics 4 and 5 finish? | Yes. It shares two seams with epic 4 (the route lookup and the one-line lists), and each plan says the second to land adopts the first. |

## 10. Rules every story follows

- Branch `pant-<ticket-number>-<story-id>` from `dev`, pushed before the first edit; one pull request to `dev`; the body names the ticket and carries the tail of `scripts/verify` (ending `VERIFY OK <commit>`). The review closer merges after the Pantheon gate (D43, D44). No GitHub Actions.
- Failing tests first, named after the acceptance criterion. Tests use no network, `CARDEA_TEST=1`, and `TMPDIR` and `CARDEA_HOME` in a scratch directory outside the repository. Carriers, meeting platforms, bot services and calendars are tested against fakes in the repository, never a live service.
- Every command is an operation; the parity test (`apps/receptionist/test/control/parity.test.ts`) stays green; its exclusion list gains only the three operations section 4.10 keeps off MCP (D27). Each story registers its operations in its own file under `apps/receptionist/src/operations/ops/` and asserts them in its own test file.
- The widening settings and operations follow section 4.12. A typed confirmation is never used in place of an approval.
- Text from outside (invitation title, description and location, organiser and attendee addresses, speaker labels, a provider's error text) is data: never in model input except what a participant says, which is a `party` turn; an `untrusted` field to API and MCP clients; text and never HTML in the operator UI; never in a log line or in an event's `data`.
- An event that is not selected as an invitation is never stored, logged or published.
- An adapter never calls the conversation host; only the meeting runner does. Only the runner calls a joiner.
- The engine (`packages/conversation`) gains nothing in this epic (D22).
- The invitation parser and the join policy call no model and no network.
- A meeting link or a dial-in digit string is never written to a log or an event, and is shown to an operator only masked.
- New adversarial cases are added to `docs/research/conversation-safety-test-catalogue.md` with ids.
- A migration takes the next free number after merging `origin/dev`. A story that merges after another renumbers its own unmerged file.
- The shared one-line-per-item lists (`ContactIdKind`, `apps/receptionist/src/adapters/index.ts`, `test/http/operator-routes.snapshot.json`, the command map in `test/operations/thin-wrappers.test.ts`, the inputs in `test/control/confirm.test.ts`) get the story's own lines, added after merging `origin/dev`.
- Fixtures use placeholder names, example domains, invented meeting ids and the fictional number range. No real calendar address, meeting link, token or personal data.
- Any package, image or service named in a story is checked at build time: name, exact version, licence, that it installs under `npm ci --ignore-scripts` where it is a package; the evidence goes in the pull request.
- Providers, keys, calendar addresses and any public address come from wizard steps, never operator prerequisites (D45).
