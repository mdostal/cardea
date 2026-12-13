# Meetings

The receptionist can be invited to a meeting, screen whoever is there, and then bring you in or take a message. This is being built story by story (`.pHive/epics/cardea-s2-meetings/`). Today the settings below and the invitation parser exist and nothing joins a meeting yet. Joining, the dial-in channel and the calendar adapters have their own stories and will add their own sections here.

## Settings

Each receptionist has its own meeting settings. Nothing reads them yet: the last column says which story makes each one act. Every one has a default, so nothing has to be set by hand, and the defaults are the careful choice: an invitation from somebody you have not listed is held for you, no audio is recorded, and a dial-in number is only called in the country of the receptionist's own number.

```bash
cardea settings show studio                                             # every key, with its value
cardea settings set studio meetings.trusted_organisers.add host@example.com   # a person confirms at the prompt
cardea settings set studio meetings.sync_minutes 10
```

A **protected** key widens what an invitation can do, what it can cost, or who hears the meeting. Only a person answering the prompt in a terminal changes one, in either direction. `--yes` does not apply, and over the operator API or MCP `settings.set` only creates a pending approval (see [control-surfaces.md](control-surfaces.md)).

| Key | Default | What it may be | Protected | What it does | Acts from story |
|---|---|---|---|---|---|
| `meetings.auto_join` | `trusted_organisers` | `trusted_organisers`, `anyone`, `off` | yes | Which invitations are joined with no person involved. The others are held for you. | `j3-meetings-store-policy-ops` |
| `meetings.trusted_organisers` | none | up to 100 email addresses, changed with `meetings.trusted_organisers.add` and `.remove` | yes | The organisers whose invitations are joined by themselves. | `j3-meetings-store-policy-ops` |
| `meetings.select` | `attendee` | `attendee`, `every_event` | yes | Which calendar events are invitations: those that list `meetings.invite_address`, or every event (for a calendar that is the receptionist's own). Other events are never stored. | `j3-calendar-contract-ics` |
| `meetings.invite_address` | none | an email address, or `none` | yes | The address people invite. The calendar's setup step asks for it. | `j3-calendar-contract-ics` |
| `meetings.joiners` | none | not typed: added with its own questions and secrets by `meetings.joiners.add` | – | The ways to join a meeting by its link. | `j3-meetings-store-policy-ops` |
| `meetings.order` | `dial_in,browser,hosted` | one or more of the three, separated by commas | yes | The ways in, in the order they are tried. One that is left out is not used. | `j3-meeting-join-contract` |
| `meetings.record_audio` | `false` | `true`, `false` | yes | Whether meeting audio is recorded. It does not follow the setting for calls. | `j3-meeting-screening` |
| `meetings.listen` | `conversation` | `conversation`, `addressed` | no | Whether everything said is answered, or only what is said to the receptionist. | `j3-meeting-screening` |
| `meetings.dial_in.allowed_countries` | `own` | `own` (the country of the receptionist's own number), or up to 20 two-letter country codes separated by commas | yes | The countries a dial-in number may be in. | `j3-dial-in-join` |
| `meetings.dial_in.settle_seconds` | 8 | 1 to 60 | no | How long after the last digit the conference's own prompts are ignored. | `j3-dial-in-join` |
| `meetings.sync_minutes` | 5 | 1 to 60 | no | How often the calendar is read. | `j3-invite-auto-join` |
| `meetings.join_before_seconds` | 30 | 0 to 600 | no | How long before the start the receptionist joins. | `j3-invite-auto-join` |
| `meetings.late_join_minutes` | 10 | 0 to 60 | no | How long after the start it still joins; after that the meeting is missed. | `j3-invite-auto-join` |
| `meetings.admit_wait_seconds` | 300 | 30 to 900 | no | How long it waits to be let in. | `j3-meeting-join-contract` |
| `meetings.operator_wait_seconds` | 120 | 30 to 600 | no | How long it waits for you after asking you to join. | `j3-meeting-screening` |
| `meetings.max_minutes` | 60 | 1 to 240 | yes | The longest it stays in one meeting. | `j3-meeting-screening` |
| `meetings.max_joins_per_day` | 8 | 1 to 50 | yes | The most meetings it joins in a day. | `j3-meetings-store-policy-ops` |
| `meetings.keep_days` | 30 | 1 to 3650 | no, but a shorter period deletes sooner and needs a confirmation | How long a past meeting is kept. | `j3-meetings-store-policy-ops` |

The audit records a change of a setting with its value before and after. For `meetings.invite_address` and `meetings.trusted_organisers` it records only that the key changed, never an address. Addresses are kept in lower case and must be plain ASCII, so an address that only looks like a trusted one is never taken for it.

## The invitation parser

The parser takes the parts of an invitation that can hold a way into a meeting and returns at most one meeting link and at most one dial-in. It is pure code: no model reads the invitation, nothing is fetched, nothing is logged.

```ts
parseInvite(
  { conference?: [{ kind: 'link' | 'phone', value, digits? }], location?, description? },
  { allowedCountries: ['US'] },
)
// → { platform, link?, dialIn?: { e164, digits }, reason? }
```

### Input and its limits

Every field is cut to a fixed size before anything else looks at it. Text past the cut is never read.

| Field | Cap |
|---|---|
| `description` | 100,000 characters |
| `location` | 2,000 characters |
| `conference` entries | 16 entries; each `value` 2,048 characters, each `digits` 128 characters |
| A meeting link | 2,048 characters |
| Dial-in digits | 64 characters |

A field of the wrong type is ignored. A description or location holding `<` or `&` is first reduced to text:

- comments are dropped;
- `script`, `style`, `noscript`, `template`, `iframe`, `object`, `svg` and `head` are dropped with their whole content;
- an `href` value is kept as text;
- block tags become line breaks;
- entities are decoded last.

Every pattern in the parser is a literal with no quantifier inside a quantified group, and every scan moves forward. A test checks this over the directory, and a test runs a 2 MB description built to slow a careless pattern.

### Meeting links

A link is recognised only when all of these hold:

- the scheme is `https`;
- there is no user name, password or port;
- the host is one of the platform domains or a subdomain of one, matched at a dot: `example.zoom.us` is Zoom, while `notzoom.us` and `zoom.us.example.com` are not;
- the host has no trailing dot and is not an IP address;
- the path has the platform's join shape.

The fragment is removed. Anything else in the text is ignored, including `javascript:` and `http:` links, shorteners and unknown hosts.

| Platform | Domains | Join paths |
|---|---|---|
| `zoom` | `zoom.us`, `zoomgov.com` | `/j/<9–11 digits>`, `/w/…`, `/s/…`, `/my/<name>` |
| `google_meet` | `meet.google.com` | `/<abc>-<defg>-<hij>` (letters) |
| `teams` | `teams.microsoft.com`, `teams.live.com` | `/l/meetup-join/<thread>/<id>`, `/meet/<6–20 digits>` |
| `webex` | `webex.com` | `/meet/<name>`, `/join/<name>`, `/<site>/j.php` |

The platform is the link's platform. An invitation with no recognised link is `unknown`.

**Mail wrappers.** One wrapper is known: Microsoft Safe Links (`*.safelinks.protection.outlook.com`). Its `url` parameter is unwrapped once, and the result must pass the rules above. A wrapper inside a wrapper, or a wrapper without the parameter, gives nothing. The wrapper is never opened, and no link is ever fetched or followed: there is no redirect resolution and no DNS lookup.

### Dial-in numbers

A dial-in is a number written with a leading `+` (with or without `tel:`), plus the digits to send once the call connects.

- **Digits written with the number.** For example `+1 646 555 0100,,81234567890#` or `tel:+16465550100;81234567890#`, the one-tap form. The digits are taken as written. `;`, `p` and `w` become the pause mark `,`, and spaces, dashes and dots are dropped.
- **Labelled codes.** For a number written alone, the digits are built from a labelled id ("Meeting ID", "Conference ID", "Phone conference ID", "Access code", "Webinar ID", "Meeting number", "PIN") and an optional labelled numeric passcode ("Passcode", "Password", "Numeric passcode"), using the platform's template:

| Platform | With passcode | Without |
|---|---|---|
| `zoom` | `<id>#,,,,*<passcode>#` | `<id>#` |
| `google_meet` | — | `<id>#` |
| `teams` | — | `<id>#` |
| `webex` | `<id>#,,<passcode>#` | `<id>##` |
| `unknown` | `<id>#,,<passcode>#` | `<id>#` |

A number without a labelled id is not used. Digits may only be `0-9`, `*`, `#` and `,`, from 1 to 64 characters.

**Assumptions not yet checked against live bridges:** the pause mark and the Zoom and Webex templates come from the platforms' published invitation layouts. The dial-in channel story checks them against the carrier.

**Known limits:**

- A number written without a leading `+` (a national form) is not recognised.
- Labels are English only.
- A passcode with letters is not used.

### Choosing one answer

Ways in are tried in a fixed order:

1. structured `conference` entries;
2. the location;
3. the description.

Within each, they are tried in text order. Numbers with their own digits come before numbers that need labels.

- The link is the first recognised link.
- The dial-in is the first number the number policy allows.

The same invitation always gives the same answer.

### The number policy

`allowed(e164, allowedCountries)` decides whether a number may be called. A refused number gets one of these reasons, checked in this order:

| Reason | When |
|---|---|
| `not_a_number` | Not a valid number in E.164 form |
| `premium_rate` | A premium-rate number |
| `shared_cost` | A shared-cost number |
| `unknown_type` | The number's type cannot be told |
| `country_not_allowed` | The number's country is not in the receptionist's allowed list |

Number types come from libphonenumber-js's full metadata (`libphonenumber-js/max`). Toll-free, fixed-line and mobile numbers are ordinary.

### The result

The result has only these keys:

- `platform`, one of `zoom`, `google_meet`, `teams`, `webex` or `unknown`;
- `link`;
- `dialIn`, which holds `e164` and `digits`;
- `reason`, which is set only when there is no way in.

| Reason | When |
|---|---|
| `no_way_in` | There is no link and no number |
| `number_not_allowed` | There are numbers, but the policy refused them all |

The result is checked against a strict schema before it is returned, so an extra key is an error. No other text from the invitation reaches it: not the title, not words in the description, not a label.

Invitation text is data. It is never model input and never appears in a log line or an event. A meeting link or dial-in digit string is never logged, and is shown only masked.

## The meeting-join contract

A channel adapter that puts a receptionist into a meeting implements `MeetingJoiner` (`apps/receptionist/src/contracts/meeting.ts`). Every joiner—dial-in, browser bot, or hosted bot—sits behind this single contract so they can be ordered and swapped by settings.

### Types, results and reasons

- **`MeetingJoinTarget`**: `{ platform, link?, dialIn?: { e164, digits }, displayName }`. The runner builds `displayName` as `<receptionist name> (AI assistant)`; callers cannot override it.
- **`JoinResult`**: strict discriminated union—no platform text or extra fields may cross:
  - `{ state: 'joined', media: MeetingMedia }`
  - `{ state: 'refused', reason: JoinRefusal }` (`not_admitted` | `locked` | `sign_in_required` | `number_not_allowed`)
  - `{ state: 'failed', reason: JoinFailure }` (`unreachable` | `provider_error` | `bad_target`)
  - `waiting` is reported via `onWaiting()` while `join` is running; it is never a `JoinResult`.
- **`MeetingMedia`**:
  - `kind: 'text'` (`TextMeetingMedia`): for joiners whose service transcribes and speaks (browser, hosted). Driven by the shared text session (`apps/receptionist/src/meetings/text-session.ts`).
  - `kind: 'runtime'` (`RuntimeMeetingMedia`): for joiners with their own voice runtime (dial-in). Takes the `LiveConversation` once via `attach(conversation)`.
- **`LeaveReason`**: `outcome` | `scheduled_end` | `max_minutes` | `alone` | `silent` | `asked_to_leave` | `operator` | `removed` | `ended` | `handed_over` | `not_admitted` | `drain` | `cancelled`.

### The meeting runner

`createMeetingRunner` (`apps/receptionist/src/meetings/runner.ts`) is the only code that calls a `MeetingJoiner` and connects it to `ConversationHost`:

1. Filters joiners by `canJoin(target)` (offline, no platform calls) and tries them in configured order.
2. Falls back to the next joiner **at most once**, and only on `failed` with `unreachable` or `provider_error`. Any `refused` or `failed: bad_target` is final.
3. Bounds the wait to be admitted with `admit_wait_seconds`, aborting and calling `leave(meetingId, 'not_admitted')` on timeout.
4. On `joined`, calls `ConversationHost.begin` (no model call) with a `meeting` contact (`assurance: 'claimed'`, derived per receptionist from the event UID or normalised link/number) and sets the fixed announcement as the opening line. If `begin` refuses, closes the media and leaves without speaking.
5. Publishes `meeting.state` events under `meetingId` (never entering the live-call journal or live-call list), with `data` holding ids and enums only.

### Conformance suite and adding a joiner

Every joiner must pass `apps/receptionist/test/conformance/meeting-join.suite.ts`, loaded automatically by `apps/receptionist/test/conformance/meeting-join.test.ts` for every subject file under `apps/receptionist/test/conformance/meeting-joiners/`.

To add a new joiner adapter:

1. Add its channel adapter id to `MEETING_JOINER_IDS` in `apps/receptionist/src/meetings/joiner-ids.ts` (adapter descriptors have no joiner flag).
2. Declare the `can_join_meeting` feature on the created channel instance and implement `abilities`, `canJoin`, `join` and `leave`.
3. Add a subject file under `apps/receptionist/test/conformance/meeting-joiners/` exporting the subject (with its declared `abilities`: `can_wait`, `labels_speakers`, `reports_participants`). Do not edit the suite itself.

