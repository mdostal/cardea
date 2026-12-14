# Calendar

Cardea reads a receptionist's calendar to find meeting invitations. The `calendar` capability is **read-only**: Cardea never accepts, declines, creates or edits calendar events. Joining a meeting is its answer; a calendar write would let a stranger's invitation modify the operator's calendar.

## Read contract

`apps/receptionist/src/contracts/calendar.ts` defines `CalendarReader` and `CalendarEvent`:

- `CalendarReader.list(window, signal)` always returns the entire requested window (`{ from, to }` UTC instants), never only what changed.
- Every occurrence of a recurring series is identified by `(uid, originalStart)`, including after it has been moved or cancelled.
- `complete: false` indicates that at least one entry was skipped, the response size cap cut the answer, or a page failed. Callers only treat an absent event as vanished when `complete` is `true`.
- `text` (`summary`, `description`, `location`), `organiser` and `attendees` are untrusted outside data.
- Errors use `CalendarReadError` with a fixed reason enum (`timeout`, `size_cap`, `redirect_blocked`, `insecure_url`, `private_address`, `invalid_calendar`, `http_error`, `unreachable`, `aborted`, `missing_secret`) and never include the feed URL, secret or response body.

## Invitation selection

`apps/receptionist/src/calendar/select.ts` applies `meetings.select`:

- `attendee` (default): keeps only events where `meetings.invite_address` appears in `attendees` (case-insensitive). Every other event on the calendar is dropped before anything is stored, logged or published.
- `every_event`: keeps every event on the calendar, intended for a dedicated calendar that belongs only to the receptionist.

Both `meetings.select` and `meetings.invite_address` are protected settings and require a person in the terminal to change.

## When it is read

The running service reads the calendar of each receptionist every `meetings.sync_minutes` and shortly before each join; `cardea meetings sync <slug>` reads it now. What follows from a read, and what happens when one fails, is in [meetings.md](meetings.md#how-an-invitation-becomes-a-join). `cardea doctor` and `cardea status` show a calendar that cannot be read, with the fixed reason and since when, and never the address.

## The `calendar.ics-feed` adapter

`calendar.ics-feed` reads a private iCalendar (`.ics`) feed address over HTTPS. No app registration or OAuth flow is required.

- **Secret handling:** The feed address is treated as a credential (`FEED_URL` in the receptionist's secret store). It is entered only in the terminal wizard and never appears in logs, events, settings, approvals or error messages.
- **Transport bounds:** Requires `https://`, refuses private and loopback hosts unless explicitly confirmed in the wizard (`allowPrivate: true`), refuses redirects to another host or non-HTTPS scheme, enforces a request timeout, and streams the body with a hard byte cap so no more than the cap is held in memory.
- **Parsing:** Uses pinned `ical.js` behind `apps/receptionist/src/adapters/calendar/ics-feed/parse.ts`. Converts embedded `VTIMEZONE`s and IANA time zones to UTC instants, drops all-day events, expands recurring events inside the requested window, applies `RECURRENCE-ID` moves and cancellations, and skips malformed events (`complete: false`, `skipped` incremented) without failing the rest.
- **Offline doctor:** `cardea doctor` checks offline (zero network calls) that the adapter is configured, `FEED_URL` is present and well formed, and `meetings.invite_address` is set whenever `meetings.select` is `attendee`.

### Finding a private feed address

Most calendar providers offer a private read-only iCalendar (`.ics`) address in calendar settings (often labelled "Secret address in iCal format", "Private ICS link", or "Subscribe URL"). Copy that HTTPS address and paste it at the `calendar.ics-feed` wizard prompt.

Note that some calendar services refresh published `.ics` feeds slowly (sometimes hourly). Late invitations may be missed by a feed; the CalDAV and Google Calendar adapters read live, and `meetings.join` covers ad-hoc joins.
