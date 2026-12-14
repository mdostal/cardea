# Calendar

Cardea reads a receptionist's calendar to find meeting invitations. The `calendar` capability is **read-only**: Cardea never accepts, declines, creates or edits calendar events. Joining a meeting is its answer; a calendar write would let a stranger's invitation modify the operator's calendar.

## Read contract

`apps/receptionist/src/contracts/calendar.ts` defines `CalendarReader` and `CalendarEvent`:

- `CalendarReader.list(window, signal)` always returns the entire requested window (`{ from, to }` UTC instants), never only what changed.
- Every occurrence of a recurring series is identified by `(uid, originalStart)`, including after it has been moved or cancelled.
- `complete: false` indicates that at least one entry was skipped, the response size cap cut the answer, or a page failed. Callers only treat an absent event as vanished when `complete` is `true`.
- `text` (`summary`, `description`, `location`), `organiser` and `attendees` are untrusted outside data.
- Errors use `CalendarReadError` with a fixed reason enum (`timeout`, `size_cap`, `redirect_blocked`, `insecure_url`, `private_address`, `invalid_calendar`, `http_error`, `unreachable`, `aborted`, `missing_secret`, `unauthorised`, `provider_error`) and never include the feed URL, secret or response body.

## Invitation selection

`apps/receptionist/src/calendar/select.ts` applies `meetings.select`:

- `attendee` (default): keeps only events where `meetings.invite_address` appears in `attendees` (case-insensitive). Every other event on the calendar is dropped before anything is stored, logged or published.
- `every_event`: keeps every event on the calendar, intended for a dedicated calendar that belongs only to the receptionist.

Both `meetings.select` and `meetings.invite_address` are protected settings and require a person in the terminal to change.

## Setting it up

```bash
cardea settings wizard <slug> calendar
```

The first setup (`cardea init`, `cardea receptionist add`) offers the same questions; `none` leaves the calendar out, and the command above adds one later. It asks, in order:

1. Which calendar adapter to use, then that adapter's own questions. For `calendar.ics-feed` that is the private feed address; for `calendar.caldav` the server address, the user name and an app password.
2. Which events are invitations (`meetings.select`), whatever the adapter.
3. For `attendee`, the address people invite (`meetings.invite_address`). Run again, Enter keeps the answers in use.
4. For `calendar.caldav`, after the review: which of the account's calendars to read, from the list the server gives.

Before anything is stored, the calendar is read once (the next seven days) with the values just typed. When that fails the reason is shown, without the address or anything the server sent, and nothing changes.

- **An address on this machine or a private network**, of a feed or of a server, is used only when a person says yes at the prompt. `--yes` and an answers file do not say it.
- **A change of either invitation answer** on an existing receptionist needs a person at the prompt too. The audit log names the setting, never the address.
- **From the API or MCP** the same operation (`settings.wizard`) only creates a pending approval, and `receptionist.add` refuses to set up a calendar.

## When it is read

The running service reads the calendar of each receptionist every `meetings.sync_minutes` and shortly before each join; `cardea meetings sync <slug>` reads it now. What follows from a read, and what happens when one fails, is in [meetings.md](meetings.md#how-an-invitation-becomes-a-join). `cardea doctor` and `cardea status` show a calendar that cannot be read, with the fixed reason and since when, and never the address.

## The `calendar.ics-feed` adapter

`calendar.ics-feed` reads a private iCalendar (`.ics`) feed address over HTTPS. No app registration or OAuth flow is required.

- **Secret handling:** The feed address is treated as a credential (`FEED_URL` in the receptionist's secret store). It is entered only in the terminal wizard and never appears in logs, events, settings, approvals or error messages.
- **Transport bounds:** Requires `https://`, refuses private and loopback hosts unless explicitly confirmed in the wizard (`allowPrivate: true`), refuses redirects to another host or non-HTTPS scheme, enforces a request timeout, and streams the body with a hard byte cap so no more than the cap is held in memory.
- **Parsing:** Uses pinned `ical.js` behind `apps/receptionist/src/adapters/calendar/ics-feed/parse.ts`. Converts embedded `VTIMEZONE`s and IANA time zones to UTC instants, drops all-day events, expands recurring events inside the requested window, applies `RECURRENCE-ID` moves and cancellations, and skips malformed events (`complete: false`, `skipped` incremented) without failing the rest.
- **Offline doctor:** `cardea doctor` checks offline (zero network calls) that the adapter is configured, `FEED_URL` is present and well formed, and `meetings.invite_address` is set whenever `meetings.select` is `attendee`.

### Finding a private feed address

Most calendar providers offer a private read-only iCalendar (`.ics`) address in calendar settings (often labelled "Secret address in iCal format", "Private ICS link", or "Subscribe URL"). Copy that HTTPS address and paste it when `cardea settings wizard <slug> calendar` asks for it; what is typed is not shown.

Note that some calendar services refresh published `.ics` feeds slowly (sometimes hourly). Late invitations may be missed by a feed; the [CalDAV adapter](#the-calendarcaldav-adapter) reads live, and `meetings.join` covers ad-hoc joins.

## The `calendar.caldav` adapter

`calendar.caldav` reads one calendar of a CalDAV server, with a user name and an app password. CalDAV is the open protocol that many self-hosted and hosted calendars speak. It reads live: an invitation is there at the next read, with no published feed in between. No app registration is needed.

### Setting it up

Make an **app password** for Cardea in the settings of your calendar account (often under "Security"), so that it can be withdrawn on its own. Then run `cardea settings wizard <slug> calendar`, choose `calendar.caldav`, and answer:

1. **Server address.** It starts with `https://` and holds no name or password. The server's main address is usually enough: Cardea also looks at `/.well-known/caldav`, where servers say where their calendars are.
2. **User name** and **app password.** What you type is not shown.
3. **Which calendar**, after the review, from the list of the account's calendars that hold events. Only that one is read.

The password is sent as HTTP Basic authentication over https. A server that accepts only digest authentication or OAuth cannot be used; the feed adapter remains.

### What it does

- **One request per read:** the events of the chosen calendar that touch the next seven days. Nothing else of the account is asked for, and the window is read whole each time.
- **Same events as the feed:** the answer is read by the same parser, so `uid` and `originalStart` are the same. Changing from the feed to CalDAV for the same calendar keeps held and approved meetings as they are. The feed address stays in the secret store for a person who goes back.
- **Secrets:** `USERNAME`, `PASSWORD` and `CALENDAR` (the address of the chosen calendar, which usually holds the user name) are in the receptionist's secret store and nowhere else. The server address is a setting and is shown in `cardea settings show`.
- **One host:** the user name and the password go only to the host of the server address. A redirect, or a calendar, on another host is refused (`redirect_blocked`). Some hosted services keep an account's calendars on another host than their main address; give the address of that host instead.
- **Bounds:** the time limit, size cap and https rule of the feed adapter. An answer over the cap, or one that breaks off, is a failed read and never a shorter calendar, so it cancels nothing.
- **Errors:** `unauthorised` when the server refuses the account, `provider_error` for any other answer that is not CalDAV. What the server wrote is not shown. `cardea doctor` names the reason and what to do: for `unauthorised`, make a new app password and enter it in the wizard.
- **Offline doctor:** the three secrets are present and the server address can be used.

The client package is `tsdav`, pinned, behind `apps/receptionist/src/adapters/calendar/caldav/client.ts`.
