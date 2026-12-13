# Meetings

How a receptionist reads a meeting invitation. This page covers the invitation parser (`apps/receptionist/src/meetings/invite/`, story J3-02). Joining, the dial-in channel and the calendar adapter have their own stories and will add their own sections here.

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

