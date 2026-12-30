# Calendar

Cardea reads a receptionist's calendar to find meeting invitations. The `calendar` capability is **read-only**: Cardea never accepts, declines, creates or edits calendar events. Joining a meeting is its answer; a calendar write would let a stranger's invitation modify the operator's calendar.

Cardea is built first for **Cal.com** (`calendar.calcom`) and **Calendly** (`calendar.calendly`), and also supports iCal feeds, CalDAV and Google Calendar. One calendar adapter is in use at a time. They give the same events, so changing from one to another keeps the meetings already held or approved.

| Adapter | What you give it | How soon it sees a change |
|---|---|---|
| [`calendar.calcom`](#the-calendarcalcom-adapter) | A Cal.com API key (and optional self-hosted base address) | At the next read |
| [`calendar.ics-feed`](#the-calendarics-feed-adapter) | A private feed address | When the provider publishes the feed again, sometimes hourly |
| [`calendar.caldav`](#the-calendarcaldav-adapter) | A server address, a user name and an app password | At the next read |
| [`calendar.google`](#the-calendargoogle-adapter) | A client you create once, and your permission in a browser | At the next read |
| [`calendar.calendly`](#the-calendarcalendly-adapter) | A personal access token | At the next read |

[first-meeting.md](first-meeting.md) sets one up as part of the way to the first meeting. None has been read from a real provider yet ([handoff-epic-3.md](handoff-epic-3.md#not-verified-against-a-live-platform)).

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
- `every_event`: also keeps what the calendar's account organised or accepted, and events of an organiser on `meetings.trusted_organisers`. **An event somebody else puts on the calendar is dropped until it is accepted.** A feed does not say what was accepted: there only trusted organisers count, and entries with no organiser and no guests. Intended for a calendar that belongs only to the receptionist. To have notes taken in your own meetings, use [Take notes in my meetings](meetings.md#take-notes-in-my-meetings) instead, which joins only what you organised or accepted.

Both `meetings.select` and `meetings.invite_address` are protected settings and require a person in the terminal to change.

## What you answered, and what is private

An event can say what the person whose calendar it is has answered (`answer`: `organised`, `accepted`, `tentative`, `declined` or `unanswered`) and whether it is marked private (`private`). [Take notes in my meetings](meetings.md#take-notes-in-my-meetings) needs both. Where a service does not say one, the field is absent, which means not known; nothing is guessed.

| Calendar | `answer` | `private` |
|---|---|---|
| Google | Yes. On a calendar that several people share, only for events your account made or answered. An event Google made from an email has none | Yes |
| Cal.com | A booking that waits for you is `unanswered`, a rejected one `declined`. An accepted one has none, because the booking page may have accepted it for you | No |
| Calendly | No | No |
| iCalendar feed, CalDAV | No: it lists what guests answered, not whose calendar it is | When the event has a `CLASS` |

## Setting it up

```bash
cardea settings wizard <slug> calendar
```

The first setup (`cardea init`, `cardea receptionist add`) offers the same questions; `none` leaves the calendar out, and the command above adds one later. It asks, in order:

1. Which calendar adapter to use, then that adapter's own questions. For `calendar.calcom` that is the API key and an optional self-hosted base address; for `calendar.calendly` a personal access token; for `calendar.ics-feed` the private feed address; for `calendar.caldav` the server address, the user name and an app password; for `calendar.google` the client id, the client secret and which calendar.
2. Whether it also joins online meetings from this calendar (`meetings.join`). Enter says no when the receptionist answers a phone number and yes otherwise; a receptionist already set up keeps what it has. A no sets `meetings.auto_join` to `off` and skips the next three questions.
3. Which events are invitations (`meetings.select`), whatever the adapter.
4. For `attendee`, the address people invite (`meetings.invite_address`). Run again, Enter keeps the answers in use.
5. The opening line it says in a meeting (`meetings.opening_line`), shown as it will sound with the receptionist's name filled in.
6. For `calendar.caldav`, after the review: which of the account's calendars to read, from the list the server gives. For `calendar.google`, after the review: the permission to read events, given in a browser.

Before anything is stored, the calendar is read once (the next seven days) with the values just typed. When that fails the reason is shown, without the address or anything the server sent, and nothing changes.

- **An address on this machine or a private network**, of a feed or of a server, is used only when a person says yes at the prompt. `--yes` and an answers file do not say it.
- **A change of either invitation answer** on an existing receptionist needs a person at the prompt too. The audit log names the setting, never the address.
- **From the API, MCP or the browser setup** the same operation (`settings.wizard`) only creates a pending approval. A calendar chosen while a new receptionist is set up in the browser (`receptionist.add`) does not stop the setup: the receptionist is created without it, and the calendar becomes one pending approval. The calendar's step in the browser has a password box for what it signs in with (the feed link, the Cal.com API key, the Calendly token, or the CalDAV user name and password), marked as kept secret until approved; it is sent once, with the setup, and waits apart from the approval's input, in the install's registry database (`instance.db`), for at most the approval's wait (a day by default, `approvals.wait_minutes`). Until `cardea approve <id>` is run at a terminal nothing of the calendar is used and no secret is written; approved, the adapter is set and the value goes to the receptionist's secret store. `cardea refuse <id>` deletes the held value; one whose approval expired is deleted by the next `cardea approvals` or approval request. A box left empty makes no approval: the receptionist is still created, without the calendar, and the setup's result names the command that sets it up at the terminal (`cardea settings wizard <slug> calendar`). A private or loopback address cannot be confirmed from the browser.

## Busy times

`CalendarReader.busy(window, signal, { calendars })` returns busy intervals (start and end, UTC) and whether every calendar could be read; never a title, a person or a place (S13.6, the read-only half of D57). `calendar.google` asks freebusy.query for the receptionist's calendar and every id in the policy's `busy_calendars`. The other adapters (`calendar.ics-feed`, `calendar.caldav`, `calendar.calcom`, `calendar.calendly`) have their busy times worked out from `list`: every event that is not cancelled is busy for its whole length (`apps/receptionist/src/calendar/busy.ts`). Nothing is ever written to a calendar; blocking one calendar from another stays with D57.

## Calendar policy

The rules about when you may be booked and which booking page goes to whom are a per-receptionist calendar policy, imported from your own file with `cardea policy import <slug> --file <your-policy.yaml>` and read back with `cardea policy show <slug>`. It is separate from the calendar adapter: the adapter reads events, the policy decides what may be offered. The setup wizard does not ask for it, and its review page lists only the choices made in it; import a policy with the command above once the calendar is set up. The format, the booking tiers and the leak guard are in [booking.md](booking.md#calendar-policy-and-booking-tiers).

## When it is read

The running service reads the calendar of each receptionist every `meetings.sync_minutes` and shortly before each join; `cardea meetings sync <slug>` reads it now. What follows from a read, and what happens when one fails, is in [meetings.md](meetings.md#how-an-invitation-becomes-a-join). `cardea doctor` and `cardea status` show a calendar that cannot be read, with the fixed reason and since when, and never the address.

## The `calendar.calcom` adapter

`calendar.calcom` reads bookings from Cal.com (cloud or self-hosted) through the Cal.com v2 API (`GET /v2/bookings`, `cal-api-version: 2026-05-01`), live and read-only.

### Setting it up

1. Open `https://app.cal.com/settings/developer/api-keys` (or Settings -> Developer -> API keys on a self-hosted Cal.com) and create an API key.
2. Run `cardea settings wizard <slug> calendar`, choose `calendar.calcom`, and paste the API key (what you type is not shown).
3. Leave the base address blank for Cal.com Cloud (`https://api.cal.com`), or enter your self-hosted `https://` address. A private or loopback address is used only after you confirm it in the terminal.

### What it does

- **The whole window, every time.** Each read polls the requested window page by page (`limit=100`, cursor pagination). A `429` or `5xx` is retried once before failing with `provider_error`. If a later page fails, the read returns what it has with `complete: false`, so nothing missing is mistaken for cancelled.
- **Mapping:** `icsUid` (or `uid`) is the event uid; `accepted` maps to `confirmed`, `pending` and `awaiting_host` to `tentative`, and `cancelled` and `rejected` to `cancelled`. Hosts' addresses are included in `attendees` so `meetings.select: attendee` works. A web address in `location` (or deprecated `meetingUrl`) becomes a structured `conference` link.
- **Secrets:** `API_KEY` is kept in the receptionist's secret store and nowhere else.
- **Offline doctor:** checks that `API_KEY` is present and the base address (if set) is valid HTTPS.

## The `calendar.ics-feed` adapter

`calendar.ics-feed` reads a private iCalendar (`.ics`) feed address over HTTPS. No app registration or OAuth flow is required.

- **Secret handling:** The feed address is treated as a credential (`FEED_URL` in the receptionist's secret store). It is entered in the terminal wizard, or once in the browser setup of a new receptionist (held until approved, see above), and never appears in logs, events, settings, approvals or error messages.
- **Transport bounds:** Requires `https://`, refuses private and loopback hosts unless explicitly confirmed in the wizard (`allowPrivate: true`), refuses redirects to another host or non-HTTPS scheme, enforces a request timeout, and streams the body with a hard byte cap so no more than the cap is held in memory.
- **Parsing:** Uses pinned `ical.js` behind `apps/receptionist/src/adapters/calendar/ics-feed/parse.ts`. Converts embedded `VTIMEZONE`s and IANA time zones to UTC instants, drops all-day events, expands recurring events inside the requested window, applies `RECURRENCE-ID` moves and cancellations, and skips malformed events (`complete: false`, `skipped` incremented) without failing the rest.
- **Offline doctor:** `cardea doctor` checks offline (zero network calls) that the adapter is configured, `FEED_URL` is present and well formed, and `meetings.invite_address` is set whenever `meetings.select` is `attendee`.

### Finding a private feed address

Most calendar providers offer a private read-only iCalendar (`.ics`) address in calendar settings (often labelled "Secret address in iCal format", "Private ICS link", or "Subscribe URL"). Copy that HTTPS address and paste it when `cardea settings wizard <slug> calendar` asks for it; what is typed is not shown.

Note that some calendar services refresh published `.ics` feeds slowly (sometimes hourly). Late invitations may be missed by a feed; the [CalDAV adapter](#the-calendarcaldav-adapter) and the [Google adapter](#the-calendargoogle-adapter) read live, and `meetings.join` covers ad-hoc joins.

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
- **Errors:** `unauthorised` when the server refuses the account, `provider_error` for any other answer that is not CalDAV. What the server wrote is not shown. `cardea doctor` names the reason and what to do: for `unauthorised`, run the wizard again, with a new app password if the old one was withdrawn.
- **Offline doctor:** the three secrets are present and the server address can be used.

The client package is `tsdav`, pinned, behind `apps/receptionist/src/adapters/calendar/caldav/client.ts`.

## The `calendar.google` adapter

`calendar.google` reads one Google calendar through the provider's API, live and read-only. Conference details that an invitation carries as fields (the link, the dial-in numbers and their PINs) do not have to be found in its text.

**The simpler path:** a Google calendar also has a "Secret address in iCal format" in its settings page. `calendar.ics-feed` takes it with no client to create and no permission that can end; invitations can arrive later. Choose `calendar.google` when they have to be seen at once.

### In the browser: one sign-in for the whole install

On **Connect your calendar**, choose **Google Calendar**. Cardea asks for a Google client once for the whole install; after that, choosing Google goes straight to Google's own page, with nothing to type.

With no client yet, the page shows these steps, with the exact return address to copy, and offers Cal.com as the quick way (one key, no Google Cloud project):

1. In Google Cloud, create a project (or pick one) and enable "Google Calendar API" ([API library](https://console.developers.google.com/apis/library/calendar-json.googleapis.com)).
2. Under [Audience](https://console.developers.google.com/auth/audience), choose **Internal** if it is offered. Otherwise choose **External**, then **Publish app** so it says "In production". **Google limits an unverified client:** while it says "Testing", the permission ends after seven days, and because Google has not verified your app it shows a warning when you connect. For your own client that is expected (choose Advanced, then continue).
3. Under [Clients](https://console.developers.google.com/auth/clients), choose Create client. On the computer Cardea runs on (the page opened at `http://127.0.0.1:<port>`), choose **Desktop app**. Opened at any other address, choose **Web application** and add the return address the page shows, exactly, under **Authorised redirect URIs**. It is `<the page's own address>/api/v1/ui/google/return`, for example `https://cardea.example.com/api/v1/ui/google/return`.
4. Copy the client id and the client secret into the page. They are kept in the install's secret store and are never shown again.

Then tick the receptionists that should use it and press **Connect Google**. Google asks you to sign in and to allow Cardea to see and edit your calendars. That one consent covers both reading and booking for every receptionist ticked. When Google sends you back, the page names the Google account it connected and the receptionists that now read events from its main calendar and book on a calendar of their own in it ([booking.md](booking.md#google-calendar)). Every booking still waits for your yes. Once connected, ticking another receptionist and pressing **Use Google for these** sets it up without going to Google again.

- **When Google refuses the return address**, Google shows its own `redirect_uri_mismatch` page and does not come back. On another address than 127.0.0.1, the page asks you to confirm that you added the address before it sends you to Google. If Google still did not send you back, the page says so on your next visit, names the exact address and says what to change: add it to a Web application client, or open Cardea at `http://127.0.0.1` on its own computer with a Desktop app client. If Google sends you back but will not trade the answer, the page names the address too.
- **Remove Google** gives the permission up at Google (revoke) and takes Google away from every receptionist on that client, with their copies of the secret and the permission. If Google cannot be reached, nothing changes. The client stays, so connecting again is one consent.
- **One right more, if you want it:** the same card can ask for [Google Meet's own transcripts](meetings.md#google-meets-own-transcript). That is a permission apart; the calendar does not need it.
- **Who may do it.** Only a signed-in browser session that may write, on a page of this listener. Giving the client and removing need a session that reaches every receptionist; connecting needs each receptionist ticked. The route is `POST /api/v1/ui/google` (`apps/receptionist/src/control/ui/google-route.ts`). It is not an operation, so an API token, the operator token and MCP have no form of it ([browser-approvals.md](browser-approvals.md)). The account name comes from Google and is returned in `untrusted`.
- **Where things are kept.** The client id, the client secret, the permission and the account name are in the install's secrets (`_install/google.install/…`). Each receptionist connected gets a copy of the client secret and the permission in its own store, as if it had been set up at a terminal, so it reads and books exactly as below.

### Setting it up at a terminal

Cardea ships no Google client, so you create your own, once. `cardea settings wizard <slug> calendar` explains each step when you choose `calendar.google`:

1. In the [API library](https://console.developers.google.com/apis/library), create a project and enable "Google Calendar API".
2. Under [Audience](https://console.developers.google.com/auth/audience), choose who may use the app. With **External**, publish the app ("In production"). While it is "Testing", every permission ends after seven days and has to be given again. An app that only you use does not need Google's verification; the browser warns about it once.
3. Under [Clients](https://console.developers.google.com/auth/clients), create a client of the type "Desktop app", and copy its **client id** and **client secret** into the wizard.
4. **Which calendar:** `primary`, or the calendar id from the settings page of another calendar of the account.
5. After the review, the wizard shows an address. Open it in a browser **on the machine that runs Cardea**, choose the account and allow reading events. If your browser is on another machine, the wizard prints the `ssh -L` command that brings the answer back.

The wizard waits ten minutes. Run it again at any time to give the permission again, or to another account.

### What it does

- **Only reading events.** The permission is `calendar.events.readonly`. It cannot change anything, and it does not list your calendars, which is why the calendar is typed and not chosen from a list. It does cover the events of every calendar of the account; Cardea asks for the chosen one only.
- **The permission is given on your machine.** The wizard listens on `127.0.0.1`, on a port of the system's choice, for one request, and then stops. The answer is worth nothing without a value that never leaves Cardea (PKCE), and an answer to another request is refused. At a terminal nothing but the wizard starts this: not the API, MCP, an approval or `--yes`. In the browser, only a signed-in person does (above).
- **The whole window, every time.** Each read asks for the next seven days, page by page. If a later page fails, the read says that it is not whole, so it cancels nothing. A read takes at most 2,000 events.
- **Same events as the feed:** `uid` and `originalStart` are the ones of the calendar's feed, so changing the adapter keeps held and approved meetings.
- **Conference details are checked like text.** They go through the same invitation parser: a link to a host that is not a known meeting service is not used, and a number has to be one you allow.
- **Secrets:** `CLIENT_SECRET` and `REFRESH_TOKEN` are in the receptionist's secret store and nowhere else. The access token is kept in memory only. The client id and the calendar are settings and are shown in `cardea settings show`.
- **When the permission ends** (withdrawn in the account, seven days with an app in "Testing", or six months without a read), reads fail with `unauthorised`, and `cardea doctor` names the command that gives it again. A request for a new access token that fails for another reason is tried once more.
- **Offline doctor:** the two secrets are present.

The adapter sends its two kinds of requests itself, so there is no client package.

### Shared concierge account with plus tags

When one install runs several receptionists, they can share a single Google Calendar OAuth grant on one concierge Google account (for example `concierge@example.com`):

- **Install-level settings:** configure `concierge.google.account`, `concierge.google.client_id`, and `concierge.google.poll_seconds` (30–60 s, default 45 s) via `cardea settings install set` (or API/MCP, which creates a pending approval per D41). The OAuth client secret and refresh token stay in the secret store and appear nowhere else.
- **Plus-tag invitation routing:** invitations sent to `<account>+<receptionist>@<domain>` (for example `concierge+alpha@example.com` and `concierge+beta@example.com`) are matched case-insensitively on attendee addresses to that receptionist's slug or configured aliases. Invitations without a matching plus-tag (including bare `concierge@example.com`) are dropped and never routed to another receptionist; unmatched invites are counted at debug level without logging PII.
- **Secondary calendar per receptionist:** each receptionist provisions or binds its own secondary Google Calendar inside the shared concierge account. Bookings created by a receptionist are written only to its own secondary calendar, and free/busy checks query only that secondary calendar so one receptionist's bookings never block another receptionist's availability.
- **Incremental `syncToken` polling:** the concierge sync loop polls Google Calendar every 30–60 seconds passing `syncToken` on subsequent reads and scheduling meeting joins roughly 60 seconds before start. If Google returns `410 Gone`, Cardea clears the expired token and performs a clean full resync without creating duplicate joins.
- **Organizer normalization note:** some calendar clients strip or normalize plus-tags when forwarding invites; Cardea matches exact attendee addresses as delivered by Google Calendar.

## The `calendar.calendly` adapter

`calendar.calendly` reads the operator's Calendly scheduled events through the Calendly API (`https://api.calendly.com`), live and read-only. No OAuth app registration or webhook endpoint is required.

### Setting it up

1. Open [Calendly API & Webhooks](https://calendly.com/integrations/api_webhooks) and choose **Get a token now** under Personal Access Tokens.
2. Tick these two read-only scopes: `users:read` and `scheduled_events:read`.
3. Run `cardea settings wizard <slug> calendar`, choose `calendar.calendly`, and paste the token; what you type is not shown.

### What it does

- **Read-only polling:** reads `GET /users/me` once for the user URI, then `GET /scheduled_events` page by page for the requested window. If a later page fails, the read returns what it collected with `complete: false`, so nothing missing is treated as cancelled.
- **Invitee caching and rate limits:** `GET /scheduled_events/{uuid}/invitees` is called only for active events in the window that have not been read before, at most four at a time, and cached in memory for the window to stay within the free plan's 50 requests/minute limit.
- **Conference links and phone locations:** a `location.join_url` becomes a `conference` link only once `location.status` is `pushed` (until then the event is read without a link and picked up on the next read under the same `uid`). Phone locations become `conference` phone entries and pass through the invitation parser.
- **Secrets and missing scopes:** `PERSONAL_ACCESS_TOKEN` is stored only in the receptionist's secret store and never appears in logs, settings, approvals or error messages. A `403` response that names `required_scopes` reports which of the two required scopes is missing.
- **Offline doctor:** checks that `PERSONAL_ACCESS_TOKEN` is present in the secret store without making any network calls.
